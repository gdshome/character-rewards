# Character Rewards

A SillyTavern extension. Earn points by chatting to a character, and unlock images of them as your points grow.

It has two parts in this one repository:

- **The server plugin** keeps the images and every account's points. It only hands over an image to an account that has earned it.
- **The extension** shows points and unlocked images in SillyTavern's page.

## Install

You need access to the server and a SillyTavern administrator account.

1. On the server, open a terminal in SillyTavern's `plugins` folder and run:

   ```
   git clone https://github.com/gdshome/character-rewards
   ```

   With Docker, use the folder on your computer that is mounted as `/home/node/app/plugins`.
2. In `config.yaml`, set `enableServerPlugins: true`. If several people use the server, `enableUserAccounts` must be `true` as well.
3. Restart SillyTavern.
4. In SillyTavern, open **Extensions > Install extension**, paste this repository's address and choose **Install for all users**. If you already have it just for yourself, use the move button beside it in **Manage extensions** instead, which makes it available for all users.

A plugin can do anything that SillyTavern can do on the server, so only install plugins you trust.

## Add reward images

Sign in as an administrator, open **Extensions > Character Rewards > Manage rewards**, choose a character and drop in your images. You can bookmark that page. Its address is `/api/plugins/character-rewards/manage`. Other accounts can't open it.

The rewards count for every account. They go to the character with the same card file name, or else to any character with the same name.

## How points work

- Each message you send in a one-to-one chat earns 10 points, and 1 more for every 100 characters, up to 10 more. Group chats don't earn points.
- Messages under 3 characters, the same message twice in a row, and messages within 5 seconds of the last one earn nothing.
- Every account has its own points for each character. Renaming a character keeps them, unless the new name belongs to another character's rewards.
- Unlocked images are also copied into the character's normal gallery (**Show Gallery**). Removing a reward doesn't remove those copies.

The server can't tell whether a person or a script wrote a message, so somebody determined could earn points without really chatting. A locked image can't be opened without the points.

## New characters

The extension gives every character that is added to an account the SillyTavern tag "New" and takes the tag away after a week. A "New" tag that you add yourself goes after a week too. Characters you already had aren't tagged.

This happens while SillyTavern's page is open. A character added from an app gets the tag the next time the page is loaded, and its week counts from when it was added. To switch this off for your account, use the checkbox in **Extensions > Character Rewards**.

## Taproom

The Taproom Android app needs version 2.3 or later to work with the server plugin. Its messages earn points on the server straight away.

## Update

1. The plugin updates itself when SillyTavern restarts, unless `enableServerPluginsAutoUpdate` is `false`. Then run `git pull` in `plugins/character-rewards` before restarting.
2. Update the extension in **Extensions > Manage extensions**.

When the plugin starts for the first time, it brings along the points that accounts earned with version 1. **Manage rewards** offers to bring along images that you added with version 1's testing tools.

## Where things are kept

Everything is in `_character-rewards` in SillyTavern's data folder: the images, their points (`rewards.json`) and a file with points for each account. Include it in your backups.

## Without the server plugin

The extension still works as version 1 did. Points are kept in each account's settings, and the images come from `rewards.json` and the `rewards` folder in this repository. Locked images are then only hidden, not protected, and anybody can see them here.

- To switch on the old testing tools, create an empty file called `testing-on.txt` in the extension's folder and reload SillyTavern. Never commit it.
- To publish images this way, use **Export for release**, unpack the download into this folder, then commit `rewards.json` and the `rewards` folder.

## For the maintainer

- When you publish changes, raise the version number in all three places in `manifest.json` (`version`, `js` and `css`) and in `package.json`, or caches may keep serving the old files.
- Points per message and the cooldown are set in `config.js`. Both parts use it.
