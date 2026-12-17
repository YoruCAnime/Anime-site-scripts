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

#### 3. ⭐ Double-click the setup file

A website can't save into your folders by itself, so a small helper on your PC does it. The setup file does all of
that for you.

1. **[⬇️ Download this ZIP](https://github.com/YoruCAnime/Anime-site-scripts/archive/refs/heads/main.zip)**, then
   right-click it > **Extract All**. Keep the folder somewhere safe, like Documents.
2. Open the folder, then the **`anikototv`** folder inside it.

> [!TIP]
> ### 👉 Double-click `SETUP - double-click me`
> Press **Enter** when it asks, and wait for **ALL DONE**. It installs what's missing (Python and ffmpeg, both free),
> starts the helper, and makes it start with Windows.

If Windows says it "protected your PC", click **More info** > **Run anyway**.

#### 4. Try it

Open an episode on anikoto or reanime, press play, then press `]`. A small **✓ Screenshot saved** shows in the corner.

Your screenshots and videos are in **Pictures > Anime captures**, named like
`2026-10-25 14-03-27 The Apothecary Diaries S3E1.jpg`. Nothing is ever overwritten.

### Save to a different folder

1. In the `anikototv` folder, right-click **`settings.json`** > **Open with** > **Notepad**. (The setup makes it. This is
   not a Tampermonkey setting.)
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
| "the capture helper is not running" | Double-click **SETUP** again. It only installs what's missing, so it's safe to repeat. |
| You moved the folder | Double-click **SETUP** again in the new place. |
| Windows blocks the setup file | Right-click the ZIP > **Properties** > tick **Unblock** > **OK**, then extract it again. |
| Can't find the `anikototv` folder | Search File Explorer for `start-helper.vbs`. |

<details>
<summary>Rather do it by hand?</summary>

1. Press the Windows key, type `powershell`, press Enter, and paste these one at a time:

   ```
   winget install -e --id Python.Python.3.13
   ```

   ```
   winget install -e --id Gyan.FFmpeg
   ```

2. Close that window, open PowerShell again, and paste:

   ```
   py -m pip install pillow numpy
   ```

3. Double-click `start-helper.vbs` (it runs hidden, no window). To start it with Windows, put a shortcut to it in the
   folder that opens with Win + R > `shell:startup`.

</details>

**To remove it:** delete "Anime Capture helper" from the folder that opens with Win + R > `shell:startup`, restart the PC,
then delete the folder you downloaded and the script in Tampermonkey.

### Good to know

- Only the video is captured, never the player's buttons. Screenshots are full resolution, under 200 KB each.
- Window mode comes on when you press play. After `Esc` it comes back when you resume the video (pause, then play).
- If a server stops working, the script switches to the site's next one and carries on at the same moment.
