# Using Everyspace from a desktop assistant (local, experimental)

A small program on your own computer that an AI assistant can ask a few questions. It follows the
[Model Context Protocol](https://modelcontextprotocol.io/specification) (revision 2026-07-28, and the older
`initialize` style up to 2025-11-25).

## Run it

You need Node 22 and this folder. Nothing to install.

    node agent/mcp/server.mjs < agent/examples/session.jsonl

That plays an example conversation and prints the replies. On its own the server waits for messages.

## Connect a desktop assistant

In the assistant's MCP settings (Claude Desktop: Settings, Developer, Edit Config) add, with the real path:

    {
      "mcpServers": {
        "everyspace": { "command": "node", "args": ["/full/path/to/agent/mcp/server.mjs"] }
      }
    }

Restart the assistant. It has not yet been tried inside a desktop assistant; the tests speak the protocol to it directly.

## What it can do

| Tool | Answers |
|---|---|
| `compare_platforms` | Which sites can share calendar links, and whether outside software may create listings |
| `rentable_ideas` | Which spaces could be rented, from a property you describe, and what to ask next |
| `listing_draft` | Your words arranged as listing text, with the steps for each site |
| `recognise_listing_link` | Which site a link is from |
| `booking_conflicts` | Which bookings in a list you give overlap |
| `block_dates_dry_run` | What blocking dates would do. It blocks nothing |

Every answer has the same shape (`cp-contract/1.0`, see `openapi.yaml`): the result, how sure it is
(`status`), sources, what is missing and warnings. `verified` means every fact in the answer was read on the site's
own page on the date shown; if only some were, the answer is `assumed` and a warning gives the count.
`unavailable` with `null` means unknown, not "no". A dry run answers `requires_authorization` with no value; the
change it would make is described in `next_actions`.

## Honest limits

- No account, no calendar, no address lookup, no live prices, no income figures.
- Nothing is changed, posted, booked or sent. It opens no network connection and reads and writes no file.
- Site facts are a dated snapshot. Rules are on file for few places. Nothing here is legal advice.
- The dry run's memory and audit log disappear when the program stops.
- A dry-run `idempotency_key` can be replayed for the last 200 previews. An older one is refused as expired. After
  10,000 expired keys, new keys are refused until the program restarts.
- With a cleaning time, `booking_conflicts` needs check-in and check-out hours, not dates alone.
- What you type in a chat goes to the assistant's maker, under their terms.
- Text you or a web page wrote is returned marked as untrusted. An assistant should still be watched: a marker
  cannot force it to ignore instructions hidden in text.
