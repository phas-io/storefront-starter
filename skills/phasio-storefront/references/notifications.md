# Customer notifications

This page tells you how to set up the customer emails of the storefront: Phasio sends a webhook when something happens to an order, and the storefront emails the customer with a link to the order on the storefront.

## Why

Phasio's own customer emails link to the Phasio customer portal. A store with a custom storefront usually turns them off, and then its customers get no email. The webhook receiver in `src/app/api/phasio/webhooks/[event]/route.ts` replaces them. It is off until its environment variables are set.

| Phasio trigger | URL path | Email |
|---|---|---|
| `ORDER` | `/api/phasio/webhooks/order-created` | "We received your order" or "We received your quote request" |
| `QUOTE_CONVERTED` | `/api/phasio/webhooks/quote-converted` | "Your order is confirmed" |
| `ORDER_UPDATED` | `/api/phasio/webhooks/order-updated` | A status email, only when the order is in a Kanban column listed in `STATUS_EMAILS` |
| `MANUFACTURER_COMMENTED` | `/api/phasio/webhooks/manufacturer-commented` | The message from the store's team |

- The email goes to the contacts subscribed to the order whose notification preference is email: the people Phasio's own emails go to. A customer who orders on the storefront is subscribed to that order. The storefront reads the contacts from the Manufacturer API.
- An order that the team creates directly fires both `ORDER` and `QUOTE_CONVERTED`. When both events are set up, only "Your order is confirmed" is sent.
- An order marked Internal Only gets no email. A draft quote gets no email until the team opens it. A comment by the customer gets no email.
- The delivery body does not name the event, so each event has its own URL and its own secret.

## Files

| File | Change it to |
|---|---|
| `src/lib/notifications/templates.ts` | Change the subjects and text, or the Kanban columns that send a status email (`STATUS_EMAILS`) |
| `src/lib/notifications/send-email.ts` | Use an email provider other than Resend. Change this file only. |
| `src/lib/notifications/notify.ts` | Change which events send an email, and who gets it |
| `src/lib/phasio-webhook.ts` | Do not change: signature check and decryption |

## Procedure

### 1. Collect the configuration

| Variable | Value |
|---|---|
| `STOREFRONT_URL` | The public address of the storefront, such as `https://shop.example.com`. Links in emails go to `<STOREFRONT_URL>/orders/<id>`. |
| `MANUFACTURER_API` | `https://m-api.eu.phas.io` (EU) or `https://m-api.us.phas.io` (US). Use the region of the store. |
| `MANUFACTURER_API_KEY` | A Phasio API key (`phasio_…`). Step 3. |
| `RESEND_API_KEY` | An API key of the email provider. |
| `NOTIFICATIONS_FROM` | The sender, such as `Your Store <orders@your-domain.com>`. The domain must be verified with the email provider. The name before `<` shows at the top of each email. |
| `PHASIO_WEBHOOK_SECRET_ORDER_CREATED`, `PHASIO_WEBHOOK_SECRET_QUOTE_CONVERTED`, `PHASIO_WEBHOOK_SECRET_ORDER_UPDATED`, `PHASIO_WEBHOOK_SECRET_MANUFACTURER_COMMENTED` | The secret of each webhook. Step 4. Leave one empty to turn that email off. |

- **Do not ask the user to paste an API key or a webhook secret into the conversation.** Tell them to put each one in `.env.local`, or in the environment variables of their host.
- Do not print the values, and do not write them into source files, logs, or commit messages.
- Phasio must reach the storefront over `https://` at a public address. A webhook to `localhost` is refused.

### 2. Turn off Phasio's customer emails

Tell the user to open Phasio, then **Settings** > **Workspace** > **General**, find the **Notifications** section, and turn off **Send customer notifications from Phasio**. Explain the effect first: with the switch off, customers get no order, quote, invoice, project or message emails from Phasio. Sign-in and verification codes still come from Phasio. The storefront sends only the four emails in the table above.

### 3. Create a Manufacturer API key

Tell the user to open the user menu (their name, bottom left), select **Settings**, then under **Workspace** select **Organisation & Security**, and open the **API keys** tab. They create a key for the store's organisation and choose an expiry. The key acts for its organisation, so a user who can see customers and orders must create it. The user puts the key in `MANUFACTURER_API_KEY`.

### 4. Add one webhook for each event

For each event that the store wants, tell the user to open **Developers** in the Phasio sidebar, select **Add Webhook**, choose the **Trigger**, and enter the URL:

| Trigger | URL |
|---|---|
| Order Created (`ORDER`) | `<STOREFRONT_URL>/api/phasio/webhooks/order-created` |
| Quote Converted (`QUOTE_CONVERTED`) | `<STOREFRONT_URL>/api/phasio/webhooks/quote-converted` |
| Order Updated (`ORDER_UPDATED`) | `<STOREFRONT_URL>/api/phasio/webhooks/order-updated` |
| Manufacturer Commented (`MANUFACTURER_COMMENTED`) | `<STOREFRONT_URL>/api/phasio/webhooks/manufacturer-commented` |

Then, in the actions menu (⋯) of each webhook, **Copy Secret**, and put it in the variable of that event. A secret works for its own URL only.

### 5. Set the status emails

`ORDER_UPDATED` fires on many changes: an edit, a shipping change, an archive, a Kanban move. Its payload has the order's current Kanban column (`kanbanColumnName`) and not the previous one, so the storefront cannot tell that the status changed. It emails when the order is in a column listed in `STATUS_EMAILS` (`src/lib/notifications/templates.ts`), once per order and column within 24 hours. Ask the user which columns of their board should email the customer, and put their names in `STATUS_EMAILS` exactly as they show on the board.

An order that stays in a listed column for more than 24 hours and is then changed again gets the status email again. If the store does not want this, leave `STATUS_EMAILS` empty, or do not add the Order Updated webhook.

### 6. Check

1. Deploy the storefront with the variables, or restart `npm run dev` behind an `https` tunnel.
2. In Phasio, create a quote for a test customer organisation with your own address as an email contact, and select that contact as a recipient of the quote. Expect "Your quote … is ready" with a link to `<STOREFRONT_URL>/orders/<id>`. A quote that a customer requests on the storefront gets "We received your quote request" instead.
3. Post a message on that quote as the store. Expect the message email.
4. Read the server log for a line that starts with `customer email not sent`.

The route answers once the delivery is verified (`202` when an email will be sent, `200` when none is needed) and sends the email after the response, because Phasio waits 5 seconds and does not retry.

## Diagnose problems

| Symptom | Probable cause |
|---|---|
| The webhook gets `404` with "Unknown event." | The URL path is wrong. Use one of the four paths above. |
| The webhook gets `404` with "This event is not set up." | The secret variable of this event is empty, or the server was not restarted after it was set |
| The webhook gets `401` | The secret is not this webhook's secret: it is from another webhook, was copied in part, or the webhook was deleted and added again (a new webhook has a new secret) |
| The webhook gets `503` | A variable other than the secret is missing. The server log names it. |
| `200` and no email | No email is needed: a customer's own comment, a customer's order older than 20 hours, an order the team created directly (the Quote Converted webhook sends that email), or an `ORDER_UPDATED` in a column not in `STATUS_EMAILS` |
| `202` and no email | Read the server log. "no subscribed email contact": nobody with notification preference email is subscribed to the order. "lookup failed: 401": `MANUFACTURER_API_KEY` is wrong or expired, or `MANUFACTURER_API` is for the other region. "refused the email": the email provider refused it, for example because the domain of `NOTIFICATIONS_FROM` is not verified. |
| `202`, no email and no log line | The order is Internal Only (Phasio's own emails skip it too), or it is still a draft quote. |
| No log line and no email | Phasio did not reach the storefront: the URL is not public, not `https`, or the host timed out. Phasio does not retry. |
| The customer gets two emails for each event | Phasio's customer emails are still on (step 2) |
