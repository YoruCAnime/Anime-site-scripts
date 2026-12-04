MAL DMs  (mal-dms.user.js, v1.3.0, 2026-12-04)
===============================================

NEW IN 1.3.0  (made like AniList DMs: its look, stickers, comfort features and live chat)
  - The AniList DMs look: dark navy, the name and time inside the bubbles, boxed toolbar buttons, a hint line under
    the box.
  - Stickers + emojis (the smiley button): the AniList DMs picker. Sticker tabs in a column on the left (Waguri,
    Doro, Spice and Wolf, SNAFU, Yui), a GIF tab with the moving ones, emojis, kaomoji, Recently used, and one
    search box for all of it ("holo", "good night", "hug", ...). Stickers picked one after another sit side by side.
  - GIF search with upload: with MAL GIF & Picture Picker 1.1.0 installed, its GIF button (Tenor / booru / YouTube
    search, several at once, upload your own) sits in the chat's toolbar, like the AniList GIF Picker in AniList
    DMs. Alt+G in the box opens it too. Without it the plain Tenor search stays.
  - Live chat (the lightning button in a chat): messages arrive at once, both ways. Both of you need MAL DMs 1.3.0.
    The first click explains it, the second turns it on: the plugin sends your friend ONE private MAL message with
    the chat's key (shown in the chat as one small line). Each live message is ALSO saved into MAL by the 30 s
    queue (several together in one MAL message, subject "MAL DMs live chat"), so MAL keeps the whole conversation;
    the plugin hides those copies again. Click the lightning again to send through MAL only. Live messages travel
    scrambled through the same service as AniList DMs' live chat (only you two have the key) and leave it a day
    after MAL has them.
  - Pin a chat to the top (hover it in the list: Pin).
  - Search in a chat: the magnifier or Ctrl+F. Enter = older match, Shift+Enter = newer, Esc closes.
  - A round arrow button jumps to the newest messages when you scrolled up. New messages pop in.
  - Pictures open big on click (click or Esc closes).
  - ... in the list: text size (4 sizes), background (Dark, Light, your own picture with Darken and Fill; it stays
    in this browser), the sound (the AniList DMs neko sounds: Nya, Nya (old), Anime cat girl; shared sounds; or
    Add your own: up to 10 s, 2 MB), volume, and Check for updates (an arrow and a dot on the chat button show when
    a newer version is out).
  - Your chat list settings (pins, removed chats, subjects, options, live keys) are also kept in a backup copy in
    the browser and come back if the site's storage was wiped. A full storage no longer loses things: the plugin
    first drops its own cached whole messages.
  - Now updates from github.com/YoruCAnime/mal (new install link below).

NEW IN 1.2.1
  - On GitHub now; Tampermonkey updates it from there by itself.

NEW IN 1.2.0
  - New messages are found about 20 s after they arrive, ALSO when MAL is a tab in the background (before, only
    the tab you were looking at checked, so a message could sit for hours). One MAL tab does the checking.
  - When MAL is not the page in front: a Windows notification (friend + start of the message; click it to open
    that chat) and the unread number in the tab's title, e.g. "(1) MyAnimeList". Switch: ... in the list.
  - The nya plays from any MAL tab: if the tab that found the message may not make sound (never clicked since it
    loaded), another MAL tab plays it.
  - "Failed to fetch" is gone: a request MAL did not answer is tried again quietly (3 tries); a message only
    shows after three checks in a row failed, and it clears by itself.
  - Limits: MAL must be open in some tab; a tab the browser has put to sleep (memory saver) checks nothing until
    you open it (it then checks at once).

NEW IN 1.1.0
  - Move it: drag the blue top bar anywhere. Resize it: drag any edge or corner. Place and size are remembered.
    The arrows button (or ... > "Put the chat back in the corner") puts it back.
  - Nya: the quiet AniList DMs "nya" plays when a new message arrives (only one tab plays it). ... in the list:
    on / off, volume (15 % to start), Play to hear it.
  - Remove a chat: hover it in the list and press x. Nothing is deleted on MAL; the chat comes back by itself when
    that person writes again (or type their name in the box at the top).
  - Fixed: a new message could go missing until the next check when two checks overlapped.

NEW IN 1.0.1
  - Fixed: every message showed only its short start with "…" (a pasted picture showed as just "…"). MAL's message
    pages have their own number, different from the list's; the script asked for the wrong one. The messages are
    read again once after updating.

Your MyAnimeList private messages as chats, like AniList DMs: a round chat button bottom right on every MAL page.
Click it: one chat per friend (their picture, last message, red number for unread). Click a friend: the whole
conversation, MAL's Inbox and Sent Messages merged in time order, yours on the right.

INSTALL
  With Tampermonkey installed, open this link and press Install:
  https://raw.githubusercontent.com/YoruCAnime/mal/main/myanimelist/mal-dms.user.js
  Reload your MAL tabs. Later versions arrive by themselves.

WRITING
  - Enter sends, Shift+Enter = new line (change it under ... in the list).
  - Toolbar: B, I, S, Spoiler, Link, Img, YT, Centre, Quote, GIF (the MAL GIF & Picture Picker's search + upload,
    or a plain Tenor search without it), stickers + emojis, eye = live preview on / off. Ctrl+B / Ctrl+I.
  - AniList codes work: img(link) / img220(link), youtube(link), ~!spoiler!~, ~~~centre~~~, [text](link),
    **bold**, ~~strike~~, webm(link) (MAL has no video player: it becomes a link). They are turned into MAL's
    own codes when the message is sent.
  - Pasting a picture / GIF link or a YouTube link makes it a picture / player by itself.
  - Hover a message: Reply (quotes it; select words first to quote only those), Copy.
  - What you typed is kept per chat.

MAL'S 30 SECONDS
  MAL allows one message every 30 s. The Send button counts down. Press Send anyway: the message waits as a dashed
  bubble ("Sends in 12 s") and goes out by itself; more messages typed meanwhile join it as one. "Take back" puts
  it back in the box. If MAL refuses a message, the text comes back into the box.

HOW IT TALKS TO MAL
  - Reading = MAL's own Inbox / Sent pages and message pages, with your login (no password or key anywhere).
    First start reads 5 pages of each (100 messages); "Look for older messages on MAL" in a chat reads further back.
  - Opening a chat marks its unread messages as read on MAL (it opens them, like clicking them).
  - Sending = MAL's own send form, filled in and its own Send button pressed in a hidden frame, so MAL's own
    checks run exactly as on the site. As a reply to their newest message (MAL writes "re: subject" itself);
    your own subject line: ... in the chat.
  - New messages: checked every 20 s by one MAL tab, also in the background.
  - PC layout only (MAL's phone pages are built differently).

NOT TRIED YET
  Emojis: MAL may not keep every emoji. MAL's phone layout.

TEST (offline, sends nothing)
  The offline tests (a pretend MAL: 39 + 1.3.0's checks on PC and phone, live chat between two browsers) are kept
  with the author, not in the repo.
