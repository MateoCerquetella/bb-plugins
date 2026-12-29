# Changelog

## Unreleased (skywinder fork)

- Keep native BB actions accessible and label the default summary average.
- Add optional, persistent footer readings for individual account windows.

## 0.1.17 - 2026-10-30

- Average the selected limit percentage across enabled providers with available
  data, including idle zero-use providers; exclude providers without a reading
  and cap each provider's contribution at 100%.
- Read usage from every connected machine instead of only the current thread's
  host, and include Account Pooler accounts from every machine. An account
  email seen on several machines shows once, from the most recently seen one;
  a provider with several accounts gets one overview row per account.
  `getUsage` no longer takes a thread id.
- Read Codex usage resets for the login on each machine through a new `host`
  entry. Counts from other machines are read-only: only the server's own login
  can spend a reset. The summary badge now shows the total resets available
  instead of the number of additional providers.
- Show Claude Code usage resets (the weekly session reset plus granted
  resets) for the Claude login stored on the server machine, read-only.
- Build against bb-app 0.48.0 and plugin SDK 0.6.94, which the host entry needs.
- Probe `agy` at most once per refresh interval, including after a failed
  probe, instead of spawning it again on every usage poll.

## 0.1.16 - 2026-10-26

- Keep the usage details card visible on bb 0.47.1+, where the sidebar
  footer's new `clip-path` hid the card that opens above it.
- Add an opt-in DeepSeek provider that reads the DeepSeek API balance with a
  secret API key or `DEEPSEEK_API_KEY`, and shows budget consumption against a
  user-set topped-up amount. The provider uses the official DeepSeek glyph.

## 0.1.15 - 2026-10-07

- Omit unknown provider activity from RPC responses instead of returning an
  explicit undefined value, keeping the sidebar visible when thread counts are
  unavailable or include unmapped providers such as Pi.

## 0.1.14 - 2026-09-28

- Disable process-default Codex reset actions when displaying pooled accounts.
- Preserve unknown activity when BB cannot read thread counts.
- Serialize pooled account switches, restore prior state after failures, and
  queue refreshes requested during an active load.

## 0.1.13 - 2026-09-26

- The compact summary percentage is the combined usage of accounts in use
  right now (live threads and in-flight Account Pooler routes), not the
  highest idle provider.

## 0.1.12 - 2026-09-26

- Show the current Account Pooler account on the overview row and switch it
  from provider details.
- Show Cursor in the sidebar overview again.
- Read missing ACP usage (including Grok) per provider, and use the first
  reported window when weekly and five-hour labels are absent.

## 0.1.11 - 2026-09-26

- Close the usage card when the overview summary is clicked while a provider
  details card is open.
- Show the current Account Pooler account in compact usage and details instead
  of a combined total across every pooled account.

## 0.1.10 - 2026-09-26

- Add the optional Claude Keychain service override, including expired-token
  refresh, verified credential write-back, and credential-safe error messages.
- Read Account Pooler accounts with plan-weighted combined usage and account
  details; preserve USD amounts for single accounts and enforce host scoping.

## 0.1.9 - 2026-09-21

- Show reported USD credit usage and limits in expanded provider details,
  including the dollar amounts supplied for Claude Code usage windows.
- Keep windows without cost data unchanged and avoid running provider CLIs.

## 0.1.8 - 2026-09-04

- Preserve the v0.1.6 provider set (Codex, Claude Code, Cursor, Grok, and OpenCode) and add Google Antigravity quota tracking as an opt-in provider.
- Discover `agy` from PATH and supported macOS fallback locations, use the official Antigravity mark, and show all Antigravity quota groups.

All notable changes to Usage Tracker are documented here.

## 0.1.6 - 2026-09-02

### Added

- Show Grok and OpenCode usage with independent settings, provider details,
  and their BB provider marks.
- Summarize larger provider sets with the highest usage and a `+N` count, with
  a click-open provider overview, and color usage yellow from 80% and red from
  95%.
- Show available Codex usage resets in expanded details with an explicit
  confirmation before any reset is consumed.

### Fixed

- Omit the five-hour row for Codex Pro accounts that do not report that
  limit, and let the weekly row use the full details-card width.

## 0.1.5 - 2026-08-31

### Fixed

- Keep the sidebar footer strip on one row at narrow widths, let compact
  progress rails yield before provider marks and readings, and keep refresh
  available from the responsive details card.
- Size and stack the details card from the live sidebar footer so its content
  remains visible when the sidebar is resized to its minimum width.

## 0.1.4 - 2026-08-28

### Changed

- Consolidated the Git patch release on the merged provider-key,
  compact-limit, additional-window, and provider-local failure behavior.

## 0.1.3 - 2026-08-27

### Added

- A Compact limit setting chooses whether the collapsed percentage and
  progress bar show weekly or five-hour usage. Weekly is the default.
  Contributed by [Stephen Dolan (@stephendolan)](https://github.com/stephendolan).

### Fixed

- Read the current BB provider keys for Claude Code and Cursor while preserving
  compatibility with legacy keys, and isolate an omitted provider instead of
  failing the complete usage snapshot.
- Show and retain every additional provider usage window after the canonical
  five-hour and weekly rows, with responsive scrolling, accessible focus, and
  reliable close, refresh, and Escape behavior.

## 0.1.2 - 2026-08-17

### Changed

- Migrated development types to the pinned `@get-bb/plugin-sdk` development
  dependency and raised the minimum BB version to 0.38.

## 0.1.1 - 2026-08-12

### Added

- Independent settings for showing or hiding Claude Code and Codex usage in
  the sidebar footer. Both providers remain enabled by default.

### Changed

- Provider visibility updates live after settings are saved, and the compact
  strip adapts its layout when only one provider is enabled.
- A single enabled provider now forms a compact right-aligned group with its
  refresh control, rather than retaining the full two-provider width.
- Disabling both providers hides the Usage Tracker sidebar row.

## 0.1.0 - 2026-08-11

### Added

- Initial release with compact Claude Code and Codex five-hour and weekly
  usage limits, expandable reset details, manual refresh, and last-known value
  retention.
