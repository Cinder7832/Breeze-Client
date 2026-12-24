# Breeze Client

**Breeze Client** is a free Windows game launcher. Browse games, install them with one click, launch from your library, chat with friends, and keep track of your playtime — all in one app.

**Website:** [Breeze Client Website](https://cinder7832.github.io/Breeze-Client-Website/)

---

## Features

### Games

- **Store** — Browse the catalog, search games, and switch between “all games” and curated **collections**
- **Game pages** — Screenshots, trailers, descriptions, version info, and per-game changelogs
- **Install & update** — One-click installs with pause, resume, and cancel; optional auto-update per game
- **Library** — Everything you own in one place; launch, update, or uninstall from there
- **Downloads** — See active and past downloads in one queue
- **External games** — Add games from your PC that aren’t in the store (point at any `.exe`)
- **Desktop shortcuts** — Create Windows shortcuts that still launch through Breeze (playtime counts)
- **Quick launch** — Pin favorite games to the title bar for fast access
- **Analytics** — Total playtime, most-played games, recently played, and install stats
- **Playtime sync** — Time tracked locally; syncs to the cloud when you’re signed in

### Friends & chat (Socials)

- Add friends, send requests, and see who’s online
- **Direct messages** — Real-time chat with typing indicators, replies, edits, and reactions
- **Group chats** — Create groups, invite people, and manage members
- **Rich chat** — GIFs, emoji, link previews, and pinned messages
- **Message inbox** — Unread alerts show up in the notifications bell
- **Profiles** — Avatar, banner, bio, username, favorite games, and liked games
- **Game activity** — Let friends see what you’re playing (or turn it off in settings)

### Community (on game pages)

- Leave **comments** on games
- Submit **feature ideas** and **bug reports** tied to a specific title
- Discuss and reply on community posts from other players

### Account

- Play as a **guest**, or **sign in** with email/password or **Google**
- Your account ties together friends, chat, playtime sync, profiles, and community posts
- Password reset via email if you forget it

### Notifications & news

- **Announcements** — News and updates from the bell icon in the sidebar
- **Inbox** — Friend and chat notifications in the same drawer
- Desktop notifications for launcher updates, game updates, and new releases (all configurable)

### Settings & personalization

- Choose where games are installed
- Start on Windows login, start minimized, or **close to tray** instead of quitting
- Pick your **start page** (Store or Library) and **launch mode** (windowed or maximized)
- Grid layout — 3 to 6 columns in Store and Library
- **Saved artwork** — Cache cover art for offline browsing
- Check for launcher updates and read the **launcher changelog** from Settings
- Send **bug reports** or **feature suggestions** for the launcher from the sidebar

---

## This repository

It holds the games and apps Breeze offers, and Breeze's installers under [Releases](https://github.com/Cinder7832/Breeze-Client/releases).

```text
catalogue/     what the Store lists: games.json, apps.json, collections.json
games/<id>/    one game: versions.json, images/, videos/
apps/<id>/     one app, laid out the same way
scripts/       fills in and checks the catalogue (Node only, nothing to install)
```

### Releasing a game or update

1. Upload the zip to a new GitHub Release tagged `<id>-v<version>` (for example `cubo-v0.5.0`), and write what changed in its release notes (Markdown). Breeze shows those notes within about 10 minutes. Never replace a published zip, and untick "Set as the latest release": that mark belongs to Breeze's own installer.
2. Set `version` and `zipUrl` in `catalogue/games.json` or `catalogue/apps.json`. For a new item, copy an existing entry and its folder's layout.
3. Fill in the rest (checksum, size, exe name and `versions.json`), then check it:

   ```powershell
   node scripts/fill-catalogue-metadata.js --only <id>
   node scripts/fill-catalogue-metadata.js --check
   ```

4. Commit and push. Everyone gets it straight away.

To pull a version, set its `status` to `withdrawn` in `versions.json` with a `statusReason`; don't delete it.

A zip that isn't on GitHub (Ravensdown) has no release to take notes and a date from: give its entry `dateAdded`.

---

## License

© 2026 Devanand Asai. All rights reserved.
