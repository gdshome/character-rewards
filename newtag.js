// Gives characters that were added to this account the tag "New", and takes the tag away after a week. A "New" tag
// that somebody added by hand goes after a week too. Everything is kept in the same settings file as SillyTavern's
// tags, so the two can't get out of step.
import { printCharactersDebounced } from '../../../../script.js';
import { applyTagsOnCharacterSelect } from '../../../tags.js';
import { uuidv4 } from '../../../utils.js';

const NAME = 'New';
const WEEK = 7 * 24 * 60 * 60 * 1000;
const ctx = () => SillyTavern.getContext();
const isNew = tag => String(tag.name).trim().toLowerCase() === NAME.toLowerCase();

let data; // { on, known: [avatars] or null before the first look, since: { avatar: time } }

function newTag(tags) {
    const tag = {
        id: uuidv4(),
        name: NAME,
        folder_type: 'NONE',
        filter_state: 'UNDEFINED',
        sort_order: Math.max(0, ...tags.map(t => Number(t.sort_order) || 0)) + 1,
        is_hidden_on_character_card: false,
        color: '',
        color2: '',
        create_date: Date.now(),
    };
    tags.push(tag);
    return tag;
}

/** Compares SillyTavern's characters and tags with the last look. */
export function look(now = Date.now()) {
    const { characters, tags, tagMap, saveSettingsDebounced, characterId } = ctx();
    if (!data.on || !characters.length) return;
    const before = JSON.stringify(data);
    const known = data.known && new Set(data.known);
    let changedTags = false;

    for (const { avatar, date_added: added } of characters) {
        if (!known || known.has(avatar)) continue; // nothing is new on the first look
        // It may have been added in the app while this page was closed. The week counts from then.
        const since = Math.min(now, Number(added) || now);
        if (now - since >= WEEK) continue;
        const own = Array.isArray(tagMap[avatar]) ? tagMap[avatar] : (tagMap[avatar] = []);
        if (!tags.some(t => isNew(t) && own.includes(t.id))) {
            own.push((tags.find(isNew) ?? newTag(tags)).id);
            changedTags = true;
        }
        data.since[avatar] = since;
    }

    const ids = new Set(tags.filter(isNew).map(t => t.id));
    const since = {};
    for (const { avatar } of characters) {
        const own = tagMap[avatar];
        if (!Array.isArray(own) || !own.some(id => ids.has(id))) continue; // taken away by hand
        const start = Math.min(now, Object.hasOwn(data.since, avatar) ? data.since[avatar] : now);
        if (now - start < WEEK) {
            since[avatar] = start;
        } else {
            tagMap[avatar] = own.filter(id => !ids.has(id));
            changedTags = true;
        }
    }
    data.since = since;
    data.known = characters.map(c => c.avatar);

    if (changedTags) {
        printCharactersDebounced();
        if (characterId !== undefined) applyTagsOnCharacterSelect();
    }
    if (changedTags || JSON.stringify(data) !== before) saveSettingsDebounced();
}

let waiting;
/** SillyTavern loads its list in steps, so this waits until it is quiet. */
function lookSoon() {
    clearTimeout(waiting);
    waiting = setTimeout(() => {
        try {
            look();
        } catch (error) {
            console.error('[Character Rewards] Could not update the tag "New"', error);
        }
    }, 1000);
}

export function start(store) {
    data = store.newTag ??= {};
    data.on ??= true;
    data.known ??= null;
    data.since ??= {};

    $('#cr_new').prop('checked', data.on).on('change', function () {
        data.on = this.checked;
        // Characters that were added while this was off stay as they are.
        data.known = null;
        data.since = {};
        ctx().saveSettingsDebounced();
        lookSoon();
    });

    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.CHARACTER_RENAMED, (from, to) => {
        if (from === to || !data.known) return;
        // A renamed character has another file, but it isn't new. SillyTavern moves its tags.
        data.known = [...data.known.filter(a => a !== from), to];
        if (Object.hasOwn(data.since, from)) {
            data.since[to] = data.since[from];
            delete data.since[from];
        }
        lookSoon();
    });
    for (const event of ['APP_READY', 'CHARACTER_PAGE_LOADED', 'CHARACTER_EDITED', 'CHARACTER_DELETED', 'CHARACTER_DUPLICATED']) {
        if (eventTypes[event]) eventSource.on(eventTypes[event], lookSoon);
    }
    setInterval(lookSoon, 60 * 60 * 1000); // for a page that stays open for days
}
