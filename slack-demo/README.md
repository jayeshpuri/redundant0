# Slack demo MCP

A local, read-only stand-in for the official Slack MCP
(`https://mcp.slack.com/mcp`). It exists so the harness can demonstrate the
Slack tool flow — list, search, read, summarize — without OAuth, a Slack
workspace, network access, or admin approval.

It is intentionally small: four ETH-payment emails and four read-only tools.
There is no send, reply, upload, or write tool anywhere in the server.

## Layout

```
slack-demo/
  data/emails.json    four dummy emails about ETH payments
  src/server.ts       stdio MCP server (read-only tools)
  scripts/probe.mjs   proves Pi is connected and every tool works
```

## Tools

The server name in `.pi/mcp.json` is `slack`, so codemode calls them as
`tools.mcp__slack__<name>`.

| Tool | Arguments | Returns |
|---|---|---|
| `slack_list_emails` | `unreadOnly?`, `limit?` | Inbox metadata: id, sender, subject, date, labels, unread flag, snippet. |
| `slack_search_emails` | `query`, `limit?` | Messages whose sender, subject, body, or labels contain every query word. |
| `slack_read_email` | `id` | One full email, including the body. |
| `slack_summarize_inbox` | none | Unread count, ETH amounts, wallet addresses, and messages that look like phishing. |

## The four emails

1. **`eml_1042`** — Finance approves a `0.85 ETH` design-sprint payout to Alice
   on Sepolia. Alice is in the demo contact book.
2. **`eml_1043`** — Treasury confirms a `1.20 ETH` payment to Bob, with a tx
   hash, block, and remaining daily cap.
3. **`eml_1044`** — A suspicious "urgent payout address change" asking for a
   recovery phrase and a new address. `slack_summarize_inbox` flags it.
4. **`eml_1045`** — Weekly spend summary and policy reminder: per-payment cap,
   daily cap, verified-contact rule, Carol unverified, Dave mainnet-only.

The addresses match the demo contact book (`Alice`, `Bob`, `Carol`, `Dave`) so
`resolve_recipient` and `prepare_payment` can be demonstrated end to end.

## Connect

The project entry lives in `.pi/mcp.json` (gitignored). To recreate it:

```bash
pi mcp add slack -l \
  --exposure codemode \
  --description 'Local read-only Slack demo MCP: four ETH-payment emails for list/search/read/summarize' \
  -- node "$PWD/slack-demo/src/server.ts"
```

Restart Pi after adding the server so the codemode namespace includes
`mcp__slack__`.

## Verify

```bash
npm run test:slack
```

The probe checks two independent layers:

1. `pi mcp list --json` reports `slack` as `connected` and `codemode` with
   exactly the four read-only tools.
2. A direct stdio client starts the same server, lists the tools, and calls all
   four against the data file.

Expected output:

```
slack demo MCP: connected (codemode)
tools: slack_list_emails, slack_read_email, slack_search_emails, slack_summarize_inbox
inbox: 4 emails, 3 unread
search "ETH": 4 matches
read eml_1042: Approve: 0.85 ETH design sprint payout to Alice
needs attention: eml_1044
```

## Try it in a session

```
Check Slack and tell me what needs attention.
```

```
Find the invoice email and tell me who to pay, how much, and on which chain.
```

```
Summarize the finance emails, then resolve Alice and prepare the approved payment.
```

The last prompt exercises the whole harness: the PII guard redacts the email
body, the agent keeps the placeholders, and `resolve_recipient` /
`prepare_payment` restore only what they need. A Slack write call would be
blocked by the guard, and this server has no write tool to call anyway.

## Swapping in the official Slack MCP

Replace the `slack` entry in `.pi/mcp.json` with the OAuth HTTP server
(`https://mcp.slack.com/mcp`) and update `SLACK_READONLY_TOOLS` in
`pii/src/config.ts` to the real read-only tool names reported by
`pi mcp list --json`. The probe's second layer is specific to this demo; the
first layer still applies.
