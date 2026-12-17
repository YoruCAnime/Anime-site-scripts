# Anikoto Room Sync

Keeps everyone in an anikoto Watch2Gether room (private rooms too) at the host's real spot. The site's own "Sync now"
goes to the time the room's clock says; this follows the host's actual video.

**Install (the host and every friend):** add [Tampermonkey](https://www.tampermonkey.net/), then open
[anikoto-room-sync.user.js](https://raw.githubusercontent.com/YoruCAnime/Anime-site-scripts/main/room-sync/anikoto-room-sync.user.js)
and press Install. Reload the room.

- Host plays, pauses or skips: the friends' videos do the same. Small gaps are closed by playing slightly faster or slower.
- A line under the player says how it is going. Friends have "Go to host" and "Stop following" there.
- A friend who pauses for themself is left alone until they press play.
- When the host reloads the page, the video goes back to where they were.

**What is sent:** the episode number, the video time and playing / paused, plus random ids, encrypted, through two free public
relay servers (EMQX, HiveMQ). No names, no chat, no account. As with any server, they can see the visitor's IP address.

Made by YoruC.
