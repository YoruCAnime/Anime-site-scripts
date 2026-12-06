# atsu.moe scripts

Userscripts for the manga site [atsu.moe](https://atsu.moe). Each one is separate, so install only the ones you want.
Both only run on atsu.moe, never on other sites.

## Install

1. Install the **Tampermonkey** extension in your browser.
2. Click a script's install link below, then click **Install** on the Tampermonkey page.
3. Reload any atsu.moe tabs you have open.

Tampermonkey keeps the scripts up to date from this folder.

## Atsu Comfy Reader: smooth arrow-key scrolling, right-click page saving

**[Install atsu-comfy-reader.user.js](https://raw.githubusercontent.com/YoruCAnime/Anime-site-scripts/main/atsumoe/atsu-comfy-reader.user.js)**

Works in atsu's vertical (scroll) reading mode.

| Key | What it does |
|---|---|
| `↓` / `↑` tap | a small smooth step |
| `↓` / `↑` hold | glides at an even speed and stops when you let go |
| `Shift` + arrows | faster, also while holding |

Every other key works as normal. Typing in comment boxes isn't affected.

To change the feel, edit the numbers at the top of the script in Tampermonkey (`TAP`, `GLIDE`, `FAST`).

**Saving a page:** right-click a page picture (any reading mode) and it is saved straight away as a JPEG,
named like `The Summit of the Gods ch44 p07.jpg`; a note at the top says which page. (If your browser is set
to ask where to save each file, its Save box opens with that name filled in: press Enter.) Right-click the same
page again for another copy: the browser names it `... p07 (1).jpg`, `(2)` and so on. The JPEG is made at
quality 90, which looks the same as atsu's picture even zoomed in, at about twice the size of atsu's avif /
webp file. To change that, edit `JPG_QUALITY` at the top of the script, or set `SAVE_AS_JPG` to `false` to keep
atsu's own format.

**Pictures cut over two files (manhwa / long strips):** long-strip chapters are cut into files at fixed heights, so
one picture can end up split over two or more files. Right-click such a picture and it is saved as one image, cut
out from the gap above it to the gap below it (`First Love Trap ch1 p119-121.jpg`), with nothing else from those
files. A picture that sits inside one file saves that file as before. Ordinary manga pages are never joined. Turn
it off with `JOIN_SPLIT = false` at the top of the script. Want the browser's normal menu
instead (Copy image, Search image...)? Hold `Shift` while you right-click. This replaces the browser's
"Save image as", which download managers' browser add-ons (IDM) often grab or cancel on atsu.

It also works around an atsu bug where clicking a manga or chapter lands back on the home page: if the page
hasn't moved to the link a moment after you click, the script opens it properly. Once atsu works normally again
this never kicks in.

## Atsu Next Chapters: countdown to your next chapters

**[Install atsu-next-chapters.user.js](https://raw.githubusercontent.com/YoruCAnime/Anime-site-scripts/main/atsumoe/atsu-next-chapters.user.js)**

A timeline down the left side of atsu's home page (sign in to atsu first). For every ongoing series in your
**Reading** bookmarks that you're caught up on, it counts down to the next chapter:

- **Out now**: a new chapter is up and you haven't read it yet. Click it to open that chapter.
- **Coming up**: series grouped by day (Today, Tomorrow, Friday 30 Oct...), each with a countdown and a bar that
  empties as the chapter gets closer. `≈` means the series isn't regular, so the time is a rough guess.
- **Later**: series more than two weeks away.
- **Waiting**: series atsu marks as on hiatus, ones well past their usual gap ("probably on a break"), and new
  series without enough chapters yet to tell.

Hover a card and click `✕` to hide a series, and `↻` checks again now. In a narrow window the panel folds into a
small `⏱` tab on the left edge.

**Where the times come from:** atsu itself.
- **New chapters:** atsu's own "Updates For You" list. The script checks it when you open the home page and every
  2 minutes while the home page is open, so a chapter that comes out early moves to **Out now** within minutes.
- **Countdowns:** each series' upload history on atsu. The next chapter is predicted from the gaps between its last
  releases (weekly, every 2 weeks, monthly...); steady series follow their latest gaps. Fan translations have no
  official schedule, so treat the countdowns as good estimates, not promises.

The first home-page visit looks at all your Reading bookmarks once, which takes a few seconds. After that the
script reuses what it saved and only looks at a series again when it's due, gets a new upload or you read it. It
does nothing while you read a chapter and pauses while the atsu tab is in the background. Scrolling the home page
stays as smooth as without it (the panel sits on its own layer).
