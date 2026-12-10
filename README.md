# Fieldroom Supply

[Project page and live demo](https://xavier812.github.io/fieldroom-supply/)

## Fieldroom Supply storefront and inbox

Install Node.js 24 and [Ollama](https://ollama.com/download), then run these commands from the parent directory where you want the checkout. Start Ollama before running the server.

```powershell
git clone https://github.com/xavier812/fieldroom-supply.git
cd fieldroom-supply
ollama pull qwen2.5:1.5b
node outputs/shop.mjs
```

Open the [storefront](http://127.0.0.1:4173/) or the [staff inbox](http://127.0.0.1:4173/inbox). The staff sign-in key is in `work/shop-data/staff-key.txt` and is generated on first launch. Keep that file private.

The catalog and sample policies are in `shop-data.json`. The storefront uses a browser cookie to recognize returning customers. Try the payment and tracking demo in this order.

1. Add a product and choose **Continue to demo checkout**. Simulate a decline, then approve. Approval creates one demo order. You can also cancel an unfinished checkout.
2. Open the staff inbox and use **Carrier simulator** to publish carrier scans for that order. The storefront shows the simulated tracking number and scan history after refreshing orders. The agent reads the latest scan immediately when you ask about that order.
3. Ask about a duplicate charge or a product detail the catalog does not cover. The agent creates a ticket in the staff inbox. Reply there and refresh orders and replies in the storefront to see the response.

The app binds to loopback. It uses a local payment simulator and a local carrier simulator. Checkout requires no card information. Data persists in `work/shop-data/shop.sqlite`. Set `SHOP_DATA_DIR` to change the data directory. If Ollama stops, start the Ollama app again or run `ollama serve` in a separate terminal.

### Evaluate and operate the agent

Run `node outputs/evaluate.mjs` from the workspace root. It starts an isolated storefront against the installed Ollama model and prints per-case JSON results with elapsed times. It checks grounding, fresh tracking, customer isolation, abstention, handoff, and checkout idempotency. A regression exits with a nonzero status.

The [health endpoint](http://127.0.0.1:4173/api/health) checks whether the selected Ollama model is available. **Agent activity** in the staff inbox shows outcome counts, average request latency, and model errors. The metrics table stores no question or answer text. Escalated questions are stored in their support tickets so staff can review them.

### Fixed demo address with ngrok

Connect the Windows ngrok agent to your account using the command on the [ngrok Authtoken dashboard](https://dashboard.ngrok.com/get-started/your-authtoken). From the workspace root, run `./outputs/start-stable-demo.ps1`. The script checks that the endpoint is healthy, prints its URL, and stores its process IDs in `work/stable-demo-current.json`.

The assigned ngrok dev domain stays the same across restarts for the same account. The PC, Ollama, storefront, and ngrok processes must be running for requests to succeed. The free ngrok plan may display a browser warning before the demo. The [fixed demo staff inbox](http://127.0.0.1:4176/inbox) is local-only. Its key is in `work/stable-demo/staff-key.txt`. The fixed demo has its own database and customer sessions.

For a device check, open the fixed URL on a phone with Wi-Fi disabled. Ask about the Trail Bottle, then place a simulated order. A second browser session should show an empty order list. From the local inbox, publish a scan for the phone's order, then ask for its status from the phone.

To start a temporary HTTPS demo from the workspace root, run `./outputs/start-public-demo.ps1` with the official Cloudflare executable at `work/cloudflared.exe`. The script starts an isolated database, opens a tunnel, and prints the verified URL and local staff inbox. The link stays available while the PC, Ollama, storefront, and tunnel are running. The public storefront uses secure cookies and request limits. Use fictional data in this demo.

For the [public demo's local staff inbox](http://127.0.0.1:4175/inbox), find the active instance's private key from PowerShell.

```powershell
$demo = Get-Content work/public-demo-current.json | ConvertFrom-Json
Get-Content (Join-Path $demo.dataDirectory 'staff-key.txt')
```

To stop the public demo, stop the `serverPid` and `tunnelPid` shown in that status file after confirming they're still the storefront and Cloudflare processes.

## Standalone agent

This Node.js 22+ reference agent answers read-only questions about policies, products, orders, and shipments. The model selects a route. The application controls what records can be read and what facts are returned.

## Run the demo

Install [Ollama](https://ollama.com/download) and start it, then run these commands from this directory.

```powershell
ollama pull qwen2.5:1.5b
node agent.mjs "How much does the Trail Bottle hold?"
node agent.mjs "Where is my order?" DEMO-1001
node agent.mjs "I was charged twice" DEMO-1001
```

Ollama's local API requires no key. For hosted inference, sign into the [Groq Console](https://console.groq.com/keys) and create a key. Set `GROQ_API_KEY` in the process environment via your secret manager. With that variable present, the agent uses Groq and defaults to GPT-OSS 20B. Hosted inference receives the question and public knowledge topic labels. Prefer local inference for customer messages containing personal information.

The CLI uses a fixed demo identity and synthetic data. Edit `demo-status.json` between runs to exercise a status change. Review tickets appear under `support-queue` in the current directory, or under `SUPPORT_QUEUE_DIR` if configured.

The Windows workspace demo was verified with a standalone Ollama server on `127.0.0.1:11434`. If that server has stopped, run `./work/start-ollama.ps1` from the workspace root to restart it using the downloaded runtime and model.

## Connect your store

1. From your authenticated storefront backend, import `answer` from `agent.mjs`. Pass `{ question, orderId, customerId, store }`. Get `customerId` from the authenticated session. Load the applicable order row from your order table or service using that identity and the requested order ID. The shapes for `store.orders` and `store.knowledge` are in `store.json`. Each knowledge record should answer one topic with approved customer-facing wording. Optional `keywords` restrict when a record is offered to the model. Use common words and phrases customers use for the topic.
2. Set `STATUS_API_URL` to the HTTPS shipment resource base URL and optionally set `STATUS_API_TOKEN`. Each status question makes a fresh GET to the base URL plus the URL-encoded shipment ID. The response needs `state` and `updatedAt`. Supported states are `pending`, `label_created`, `in_transit`, `out_for_delivery`, and `delivered`. Provide a custom `status(shipmentId)` adapter for a different carrier contract.
3. Set up your team to process the private ticket directory, or pass a `queue(ticket)` callback that creates a ticket in your help desk and resolves only after the write succeeds. Tickets include the customer question and may contain personal information. A customer receives a queue reference after a successful write.

The supplied CLI is a single-question demo. The live endpoint and help desk integrations require your store's configuration.
