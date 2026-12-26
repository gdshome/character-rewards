// TESTING SWITCH
// Testing features (add/reset points, reveal all images, add/edit/export reward images) are on only when a file
// called testing-on.txt exists in this folder. The file is listed in .gitignore, so Git never publishes it.
// Without it, only the images bundled in rewards.json are shown and any saved "reveal all" setting is ignored.
export const TESTING_FEATURES = await fetch(new URL(`./testing-on.txt?t=${Date.now()}`, import.meta.url), { cache: 'no-store' })
    .then(response => response.ok, () => false);

// How points are earned
export const POINTS = {
    perMessage: 10,       // for each message you send
    bonusEveryChars: 100, // +1 point per this many characters...
    maxBonus: 10,         // ...up to this many bonus points
    minChars: 3,          // shorter messages earn nothing
    cooldownSeconds: 5,   // messages sent sooner than this after the last award earn nothing
};
