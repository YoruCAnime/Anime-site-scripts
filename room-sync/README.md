# Anikoto Room Sync

Keeps everyone in an anikoto Watch2Gether room (private rooms too) at the same spot. Whoever pauses, plays or skips,
everyone's video does the same. (The site's own "Sync now" goes to the time the room's clock says instead.)

**Install (the host and every friend):** add [Tampermonkey](https://www.tampermonkey.net/), then open
[anikoto-room-sync.user.js](https://raw.githubusercontent.com/YoruCAnime/Anime-site-scripts/main/room-sync/anikoto-room-sync.user.js)
and press Install. Reload the room.

- Anyone plays, pauses or skips: everyone's video does the same. Small gaps are closed by playing slightly faster or slower.
- The host can press **Only I control** under the player; then friends' pauses stay their own.
- A line under the player says how it is going. Friends have "Go to host" and "Stop following" there.
- The chat's GIF button opens a big picker: large previews, word buttons, more while scrolling, Recent, Favourites (the star), and
  optional "Send right away". The GIF you picked shows above the message box before you send it.
- Screenshots and recordings in rooms: [Anime Capture](../README.md#anime-capture-anikoto-and-reanime) works there too.
- When the host reloads the page, the video goes back to where they were.

**What is sent:** the episode number, the video time and playing / paused, plus random ids, encrypted, through two free public
relay servers (EMQX, HiveMQ). No names, no chat, no account. As with any server, they can see the visitor's IP address.

Made by YoruC.
