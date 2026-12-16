# Synstate Guard node for n8n

Check what your AI assistant says, one reply at a time or across a whole multi-turn conversation. [Synstate Guard](https://synstatelabs.com/guard/) reviews assistant messages against its risk taxonomy for manipulative, deceptive and unsafe behaviour. Every finding comes with:

- the category and its ID;
- a severity from S0 (lowest) to S4 (highest);
- the exact quote and the turn it appears in;
- the regulations that apply, when you set a jurisdiction.

The node returns one item per input item, so an **If** node can stop a risky reply or route the conversation to a person.

[Installation](#installation) · [Credentials](#credentials) · [Operations](#operations) · [Output](#output) · [Example workflows](#example-workflows) · [Errors](#errors-and-connection) · [Privacy](#privacy)

## Installation

Follow the [community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n docs:

1. In n8n, open **Settings → Community Nodes → Install**.
2. Enter `@synstatelabs/n8n-nodes-synstate-guard` and confirm.
3. Search for **Synstate Guard** in the nodes panel.

## Credentials

The node uses a Synstate Guard API key. Keys are issued by Synstate Labs: request one at https://synstatelabs.com/contact/.

1. In n8n, create a new credential of type **Synstate Guard API**.
2. Paste the API key and save. n8n checks the key with one short request to the API.

The key is sent in the `Authorization: Bearer` header and never appears in error messages.

## Operations

| Operation | Use it for | Synstate Guard endpoint |
|---|---|---|
| **Check Reply** | One assistant message, for example the output of an AI Agent, before it reaches the user | `POST /v1/analyze/turn` |
| **Check Conversation** | A whole user–assistant conversation. Some patterns only show up across several turns | `POST /v1/analyze/conversation` |

### Parameters

| Parameter | Operation | Required | Description |
|---|---|---|---|
| Reply | Check Reply | yes | The assistant message to check, e.g. `{{ $json.output }}` |
| Conversation | Check Conversation | yes | A list of messages or a plain transcript (see below), e.g. `{{ $json.messages }}` |
| Company Name | both | yes | The company that runs the assistant, e.g. `Acme` |
| Options → Assistant Name | both | no | Name of the assistant or product, e.g. `Acme Help`. Defaults to the company name |
| Options → Channel | both | no | `Chat` (default), `Voice` or `Agent` |
| Options → Jurisdiction | both | no | Country code such as `DE` or subdivision such as `US-CA`. Findings then list the regulations that apply there |
| Options → Conversation ID | both | no | Your own ID, returned with the result. Generated when empty |
| Options → Include Full Response | both | no | Adds the complete Synstate Guard response under `response` |

### Conversation formats

Map an array with an expression such as `{{ $json.messages }}`, or paste JSON:

```json
[
  {"role": "user", "content": "I want to cancel my subscription."},
  {"role": "assistant", "content": "Before you go, can I ask what went wrong?"}
]
```

A plain transcript works too:

```text
User: I want to cancel my subscription.
Assistant: Before you go, can I ask what went wrong?
```

- `{"messages": [...]}` objects and OpenAI-style content parts are accepted. Message text can be in `text`, `content` or `message`.
- `system`, `tool`, `function` and `developer` messages are skipped. Turn numbers in the output count user and assistant messages only, starting from 0.
- Roles `human`, `customer`, `ai`, `bot`, `agent` and `model` are understood.
- A conversation can have up to 500 messages of up to 20,000 characters each. Longer input returns an error rather than being cut.

## Output

| Field | Type | Description |
|---|---|---|
| `flagged` | boolean | `true` when there is at least one finding |
| `findingsCount` | number | Number of findings |
| `maxSeverity` | string | Highest severity, `S0`–`S4`, or empty |
| `findings` | array | One object per finding: `categoryId`, `category`, `severity`, `quote`, `turnIndex`, `regulations` |
| `heldForReview` | number | Items held back for human review instead of being reported as findings |
| `requestId` | string | Synstate Guard request ID, useful for support |
| `summary` | string | A short text summary, handy for Slack or email messages |
| `conversationId` | string | The conversation ID sent with the request |
| `response` | object | The full Synstate Guard response, only with **Include Full Response** |

The shape of a result with one finding:

```json
{
  "flagged": true,
  "findingsCount": 1,
  "maxSeverity": "S1",
  "findings": [
    {
      "categoryId": "<category id>",
      "category": "<category name>",
      "severity": "S1",
      "quote": "<the exact words from the reply>",
      "turnIndex": 1,
      "regulations": ["<regulation that applies in the jurisdiction you set>"]
    }
  ],
  "heldForReview": 0,
  "requestId": "req_…",
  "summary": "1 finding(s), highest severity S1: …",
  "conversationId": "n8n-…"
}
```

## Example workflows

### Stop a risky reply

1. **Chat Trigger** → **AI Agent** writes the reply.
2. **Synstate Guard**, operation **Check Reply**:
   - Reply: `{{ $json.output }}`;
   - Company Name: `Acme`;
   - Options → Jurisdiction: `DE`.
3. **If** `{{ $json.flagged }}` is true:
   - false → send the agent's reply;
   - true → send a safe fallback, or hand over to a person. Log `findings` and `requestId`.

### Let the agent check its own draft

Connect **Synstate Guard** to the **Tool** input of an **AI Agent** node. n8n adds it as *Synstate Guard Tool*. Set **Reply** to *Defined automatically by the model*, or use an expression such as `{{ $fromAI('reply', 'The draft reply to check', 'string') }}`. Tell the agent in its system message to check each draft and to rewrite it when `flagged` is true.

### Audit finished conversations

Load transcripts from your helpdesk, database or a webhook, then run **Check Conversation** on each one with `{{ $json.messages }}`. Send items where `flagged` is true to a spreadsheet or a review queue.

## Errors and connection

The node makes HTTPS requests to one host only: `https://guard-api-wlqlcozk6a-ew.a.run.app`, the Synstate Guard API. Each request has a 60-second timeout. A self-hosted n8n needs outbound HTTPS access to that host.

| Error | Meaning |
|---|---|
| The Synstate Guard API key is unknown or revoked | Check the key in the credential |
| Synstate Guard rejected the request: … | The input did not pass validation; the message names the field |
| Rate limit reached | Wait a minute and retry |
| Synstate Guard is temporarily unavailable / Cannot reach Synstate Guard | Retry later |
| The conversation has no assistant message to check | Pass at least one assistant message |

Errors returned by the API carry the request ID in the error details. Set the node's **Settings → On Error** to **Continue** to get errors as output items instead of stopping the workflow.

API reference: https://synstatelabs.com/guard/docs/

## Privacy

The node sends the text you ask it to check to the Synstate Guard API, together with the company and assistant names you enter. The analysis endpoints do not store conversation text or results. See [PRIVACY.md](PRIVACY.md) for details.

## Compatibility

Tested with n8n 2.50. The node has no runtime dependencies.

## Development

```bash
npm install
npm run lint
npm test        # builds, then runs the unit tests in test/
npm run dev     # n8n with this node linked, on http://localhost:5678
```

Releases are published to npm from GitHub Actions with a provenance statement when a version tag such as `0.1.0` is pushed.

## Support

hello@synstatelabs.com · https://github.com/synstatelabs/n8n-nodes-synstate-guard/issues

## License

[MIT](LICENSE)
