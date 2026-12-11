# {{title}}

This is a [Stripeflare](https://github.com/janwilmake/stripeflare) Project for `{{name}}`. This project is configured for: https://{{domain}}

## Setup

1. Install dependencies: `npm install`
2. Configure your environment variables in `.dev.vars`
3. Deploy: `wrangler deploy`

## Development

- `wrangler dev` - Start local development server

Payments and balances are in `stripeflare.ts`, a copy of [Stripeflare](https://github.com/janwilmake/stripeflare).

## Payment link configuration

It is not possible to edit payment links config through the Stripe Dashboard (see [this post](https://x.com/janwilmake/status/1931336003068837919)) after creating the payment link programmatically, so if you want to change it, replace `env.STRIPE_PAYMENT_LINK` with a payment link you create yourself.
