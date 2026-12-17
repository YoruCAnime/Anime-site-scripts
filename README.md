# Anime site scripts

Userscripts for anime streaming sites.

## Anime Capture (anikoto and reanime)

Take **screenshots** and **record videos** of the episode you're watching, with one key. They save straight into a
folder on your PC.

| Key | What it does |
|---|---|
| `]` | take a screenshot |
| `=` | start recording a video (with sound) |
| `-` | stop recording |
| `[` | subtitles in your screenshots and videos: on / off |
| `Esc` / `W` | leave / go back to window mode (the player fills the browser window) |

You need **Windows 10 or 11** and **Chrome, Brave or Edge**.

### Setup (once)

#### 1. Add Tampermonkey to your browser

1. Install **[Tampermonkey](https://www.tampermonkey.net/)**.
2. Right-click its icon in the browser > **Manage extension** > turn on **Allow User Scripts**.

> [!IMPORTANT]
> Don't skip the switch: without it the keys do nothing. If you don't see it, turn on **Developer mode** on the
> browser's extensions page instead (older browsers).

#### 2. Add the script

Open **[this link](https://raw.githubusercontent.com/YoruCAnime/Anime-site-scripts/main/anikototv/anime-capture.user.js)**
and click **Install**. It updates itself from then on.

#### 3. Install what the helper needs

A website can't save into your folders by itself, so a small helper on your PC does it. It needs two free programs.

1. Press the **Windows key**, type `powershell` and press **Enter**.
2. Paste these two lines, one at a time, and press **Enter** after each. Say yes if it asks.

   ```
   winget install -e --id Python.Python.3.13
   ```

   ```
   winget install -e --id Gyan.FFmpeg
   ```

3. **Close that window and open PowerShell again**, then paste this:

   ```
   py -m pip install pillow numpy
   ```

#### 4. Start the helper

1. **[Download this](https://github.com/YoruCAnime/Anime-site-scripts/archive/refs/heads/main.zip)**, then right-click the
   file > **Extract All**. Keep the folder somewhere safe, like Documents.
2. Inside it, open the **`anikototv`** folder and double-click **`start-helper.vbs`**. No window opens: that's normal, it
   runs hidden.

**Start it with Windows (recommended):** right-click `start-helper.vbs` > **Show more options** > **Create shortcut**.
Press **Win + R**, type `shell:startup`, press **Enter**, and move the shortcut into the folder that opens.

#### 5. Try it

Open an episode on anikoto or reanime, press play, then press `]`. A small **✓ Screenshot saved** shows in the corner.

Your screenshots and videos are in **Pictures > Anime captures**, named like
`2026-10-25 14-03-27 The Apothecary Diaries S3E1.jpg`. Nothing is ever overwritten.

### Save to a different folder

1. In the `anikototv` folder, right-click **`settings.json`** > **Open with** > **Notepad**. (It appears after the helper
   has started once. This is not a Tampermonkey setting.)
2. Put your folder between the quotes, then save:

   ```
   {
     "save_folder": "D:\Anime captures"
   }
   ```

That's it, no restart needed. The folder is made for you if it doesn't exist.

### Something not working?

| What you see | Fix |
|---|---|
| Nothing happens when you press `]` | Check the **Allow User Scripts** switch (step 1), then refresh the page. The keys only work on episode pages. |
| "the capture helper is not running" | Double-click `start-helper.vbs` again. |
| It still says that | Do the last line of step 3 again, restart the PC, then double-click `start-helper.vbs`. |
| Can't find the `anikototv` folder | Search File Explorer for `start-helper.vbs`. |

### Good to know

- Only the video is captured, never the player's buttons. Screenshots are full resolution, under 200 KB each.
- Window mode comes on when you press play. After `Esc` it comes back when you resume the video (pause, then play).
- If a server stops working, the script switches to the site's next one and carries on at the same moment.
