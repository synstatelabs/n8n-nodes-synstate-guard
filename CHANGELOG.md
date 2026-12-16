# Changelog

## 0.1.0 (2026-12-16)

First release.

- Synstate Guard node with two operations: **Check Reply** (`POST /v1/analyze/turn`) and **Check Conversation** (`POST /v1/analyze/conversation`).
- Conversation input: a list of messages (JSON or an expression such as `{{ $json.messages }}`) or a plain `User:` / `Assistant:` transcript.
- Output: `flagged`, `findingsCount`, `maxSeverity`, `findings`, `heldForReview`, `requestId`, `summary`, `conversationId`; optionally the full response.
- Usable as a tool by the AI Agent node.
- Synstate Guard API credential with a connection test.
