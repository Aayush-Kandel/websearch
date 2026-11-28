# AskWeb

AskWeb is a Chrome/Chromium Manifest V3 side-panel browser extension built with zero HTML body markup (`index.html` builds its entire interface from `popup.js`), Web Speech Recognition, and Text-to-Speech. It lets you search the web by text or voice and listen to search results or active webpages aloud.

## Setup

1. Download or clone this folder.
2. Open `chrome://extensions` in Chrome (116 or newer) or a compatible Chromium browser.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the folder containing `manifest.json`.
5. Click **Mic** once if you want voice input—Chrome will open a tab (`index.html?grantMic=1`) to ask for microphone permission. Click **Allow**, then return to the side panel.

## Run

1. Click the AskWeb extension icon in the browser toolbar to open the side panel.
2. Type a query and press **Search** (or click **Mic** to search by voice or use commands like `read this page`, `open result 1`, `read result 1`, `pause`, `resume`, or `stop`).
3. Click **Read** on any search result or **Read page** to hear the active tab aloud, and use **Pause**, **Resume**, and **Stop** to control playback.
4. Expand **Voice settings** to change the speech voice, speaking speed, or auto-read behavior.

## Build

No build step or package manager is required. All files (`manifest.json`, `background.js`, `index.html`, `popup.css`, `popup.js`) run directly in the browser—after making edits, click **Reload** on the extension card in `chrome://extensions`.
