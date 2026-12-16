# Privacy Policy: Synstate Guard node for n8n

Last updated: 16 December 2026

This policy covers the Synstate Guard community node for n8n and the requests it makes to the Synstate Guard API. Synstate Labs publishes both.

## What the node sends

When a workflow or an AI Agent runs the node, the node sends one HTTPS request per input item to the Synstate Guard API (`guard-api-wlqlcozk6a-ew.a.run.app`). The request contains:

- the assistant reply or conversation you pass to the node. If that text contains personal data, the data is sent too;
- the company name, assistant name and channel you enter;
- the jurisdiction and conversation ID, if you set them;
- your Synstate Guard API key, in the `Authorization` header.

The node sends nothing else. It does not read other workflow data, files or environment variables.

## What is stored

- **The node** stores no data. n8n keeps your API key in its encrypted credential storage, like any other credential.
- **The analysis endpoints** of the Synstate Guard API do not store conversation text, context or analysis results. The result is returned to your n8n workflow, and you decide whether to keep it. n8n may keep it in its execution history, depending on your n8n settings.
- **API keys** are stored by Synstate only as SHA-256 hashes.
- **Logs.** The hosting platform keeps standard request logs for 30 days: time, path, response status, latency, IP address, user agent and request ID. Application logs record errors with the request ID and never include request bodies.

## Where it is processed

The Synstate Guard API runs on Google Cloud Run in the `europe-west1` region (Belgium). Google Cloud is our hosting provider. The node's requests are not shared with any other third party.

## Your choices

- Check only the text you need to check. Do not put personal data in the company, assistant name or conversation ID fields.
- Delete the credential, or remove the node from your workflows, to stop all requests.
- To revoke an API key, or to ask about your data, write to hello@synstatelabs.com.

## Contact

Synstate Labs: hello@synstatelabs.com · https://synstatelabs.com/
