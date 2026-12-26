# Character Rewards

A SillyTavern extension. Earn points by chatting to a character, and unlock images of them as your points grow.

## Install

1. In SillyTavern, open **Extensions > Install extension**.
2. Paste this repository's address and install.
3. Import the character cards that go with it, and keep their names unchanged.
4. Open a one-to-one chat, then choose **Character Rewards** from the wand menu to see your images.

Unlocked images are also copied into the character's normal gallery (**Show Gallery**).

Points are kept separately for each character. Group chats don't earn points.

## Update

Open **Extensions > Manage extensions** and update Character Rewards. Your points are kept.

## For the maintainer

- To switch on the testing tools, create an empty file called `testing-on.txt` in this folder and reload SillyTavern. Never commit it.
- To publish new images, use **Export for release**, unpack the download into this folder, then commit `rewards.json` and the `rewards` folder.
- When you publish changes, raise the version number in all three places in `manifest.json` (`version`, `js` and `css`), or caches may keep serving the old files.
- Points per message and the cooldown are set in `config.js`.
