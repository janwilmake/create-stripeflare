// npm test: makes a project from the template and checks that a payment is added to the balance once,
// however often Stripe sends its event. Runs in workerd (miniflare) with a fake Stripe API.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, Response } from "miniflare";

const WEBHOOK_SECRET = "whsec_test";
const project = fs.mkdtempSync(path.join(os.tmpdir(), "create-stripeflare-"));
let mf;

try {
  fs.cpSync(fileURLToPath(new URL("../template", import.meta.url)), project, { recursive: true });
  for (const file of ["package.json", "wrangler.toml", "README.md"]) {
    const p = path.join(project, file);
    fs.writeFileSync(
      p,
      fs
        .readFileSync(p, "utf8")
        .replaceAll("{{name}}", "test-project")
        .replaceAll("{{domain}}", "example.com")
        .replaceAll("{{title}}", "Test"),
    );
  }
  execSync("npm install --no-audit --no-fund", { cwd: project, stdio: "ignore" });

  const { outputFiles } = await build({
    entryPoints: [path.join(project, "main.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:workers"],
    tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
    logLevel: "error",
  });
  mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2025-06-06",
    durableObjects: { DORM_NAMESPACE: { className: "DORM", useSQLite: true } },
    bindings: {
      DB_SECRET: "test-secret-of-32-characters-long",
      STRIPE_SECRET: "sk_test",
      STRIPE_PUBLISHABLE_KEY: "pk_test",
      STRIPE_WEBHOOK_SIGNING_SECRET: WEBHOOK_SECRET,
      STRIPE_PAYMENT_LINK: "https://example.com/pay",
      SKIP_LOGIN: "true",
    },
    handleRuntimeStdio(stdout, stderr) {
      stdout.resume(); // stripeflare logs every checkout
      stderr.pipe(process.stderr);
    },
    // pi_<card> is paid with the card <card>
    outboundService(request) {
      const [, , kind, id] = new URL(request.url).pathname.split("/");
      if (kind === "payment_intents") return Response.json({ id, latest_charge: id.replace("pi_", "ch_") });
      return Response.json({ id, payment_method_details: { type: "card", card: { fingerprint: id.replace("ch_", "") } } });
    },
  });

  const call = async (url, init) => {
    const r = await mf.dispatchFetch("http://localhost" + url, init);
    return { status: r.status, text: await r.text(), cookie: r.headers.get("set-cookie")?.split(";")[0] };
  };
  const visitor = async () => {
    const { text, cookie } = await call("/me");
    return { cookie, ref: JSON.parse(text).client_reference_id };
  };
  const balance = async ({ cookie }) => JSON.parse((await call("/me", { headers: { cookie } })).text).balance;
  const pay = async ({ ref }, session, amount, card) => {
    const body = JSON.stringify({
      id: "evt_" + randomUUID(),
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: session,
          object: "checkout.session",
          payment_status: "paid",
          amount_total: amount,
          client_reference_id: ref,
          customer_details: { email: "a@example.com", name: "A" },
          payment_intent: "pi_" + card,
        },
      },
    });
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", WEBHOOK_SECRET).update(`${t}.${body}`).digest("hex");
    const r = await call("/stripe-webhook", { method: "POST", body, headers: { "stripe-signature": `t=${t},v1=${v1}` } });
    assert.equal(r.status, 200, r.text);
  };
  const five = (...args) => Promise.all([1, 2, 3, 4, 5].map(() => pay(...args)));

  const a = await visitor();
  assert.equal((await call("/", { headers: { cookie: a.cookie } })).status, 402, "no balance yet");
  await pay(a, "cs_1", 500, "card1");
  assert.equal(await balance(a), 500, "first payment");
  await pay(a, "cs_1", 500, "card1");
  assert.equal(await balance(a), 500, "the same event again");
  await five(a, "cs_2", 300, "card1");
  assert.equal(await balance(a), 800, "five at once");
  const b = await visitor();
  await five(b, "cs_3", 200, "card2");
  assert.equal(await balance(b), 200, "five at once as a first payment");

  const page = await call("/", { headers: { cookie: a.cookie } });
  assert.match(page.text, /New User balance: \$7\.99/);
  assert.equal(await balance(a), 799, "the page costs 1 cent");
  console.log("ok: a new project credits every payment once");
} finally {
  await mf?.dispose();
  fs.rmSync(project, { recursive: true, force: true });
}
