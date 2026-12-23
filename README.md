# claude-weekly-usage

A Claude Code mod that shows your plan usage from a button under the prompt box.

- The button reads `Weekly - 25%`. Click it to open a panel with your 5-hour and weekly limits and their reset times. Click again to close.
- Numbers are fetched only when you open the panel or press its refresh control.

## Install

Type this at the prompt of a terminal Claude Code session:

```
/plugin install weekly-usage --marketplace chrisperk/claude-weekly-usage
```

Installing means trusting this repository, including later updates to it.

Answer `y` to add the marketplace, then pick a scope (user scope loads it in every session). Then open a new session.

To remove it: `/plugin uninstall weekly-usage`.

## Requirements

- Claude Code with mod support, signed in with a Claude subscription. Developed on versions 2.1.347 to 2.1.355.
- The `claude` command at `~/.local/bin/claude` or on your `PATH`.

## Cost

Free and MIT licensed. A click runs `/usage`, which in testing on a subscription used no tokens and cost $0.

## What it does on your computer

- On click, runs `claude -p /usage --output-format json --no-session-persistence --safe-mode --setting-sources user` from your home folder. Safe mode turns off hooks, plugins and custom commands, and project settings are not read. Your own user settings and sign-in are used, as in any `claude` run. Claude Code contacts Anthropic to get your figures.
- Then reads `~/.claude.json` (or the one in `CLAUDE_CONFIG_DIR`). The file holds account details; the mod keeps only the time your usage was last fetched.
- Saves your weekly percentage and that time in the mod's own local store. The last reading or error line is also held for the session.
- Sends nothing to the author or any third party.

## Limits

- The button's number is from your last fetch and shows no age. It can be days old, even after the weekly reset. Open the panel to see when the data is from.
- Tried only in the desktop app on macOS. Terminal, VS Code, mobile, Linux and Windows are untested in real use; on Windows it may not find `claude`.
- It relies on the wording of `/usage` and an undocumented field in `~/.claude.json`. A Claude Code update can break either.
- The button text can be cut off in a narrow window.

This is a community project, not made or endorsed by Anthropic.
