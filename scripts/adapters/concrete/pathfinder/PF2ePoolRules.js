/**
 * PF2e compendium pool matching and exclusion rules for ItemPoolResolver.
 */

import { isPf2eCursedLootEntry } from "../../../services/curse/Pf2eCurseCatalog.js";

const PF2E_CONSUMABLE_CATEGORIES = new Set(["potion", "poison", "drug", "oil", "other", ""]);

/**
 * @param {object} entry
 * @returns {string}
 */
export function getPf2eCategory(entry) {
    return (entry.system?.category ?? "").toString().toLowerCase();
}

/**
 * @param {object} entry
 * @returns {string}
 */
export function getPf2eRarity(entry) {
    const raw = entry.system?.traits?.rarity ?? entry.system?.rarity ?? "common";
    return String(raw).toLowerCase().trim();
}

/**
 * Map PF2e rarity to the tier vocabulary used by ItemPoolResolver ceilings.
 * @param {string} rarity
 * @returns {string}
 */
export function normalizePf2eRarityForTier(rarity) {
    const r = (rarity ?? "").toLowerCase().trim();
    if (r === "unique") return "legendary";
    return r || "common";
}

/**
 * @param {object} entry
 * @returns {number}
 */
export function extractPf2ePriceGp(entry) {
    const lib = game.ionrift?.library?.system;
    if (lib?.getPrice) {
        const p = lib.getPrice(entry);
        if (typeof p === "number" && Number.isFinite(p)) return p;
    }
    const price = entry.system?.price;
    if (!price) return 0;
    const v = price.value ?? price;
    if (typeof v === "number") return v;
    if (typeof v === "object" && v !== null) {
        const credits = (v.credits ?? 0) + (v.upb ?? 0);
        return (v.pp ?? 0) * 10 + (v.gp ?? 0) + (v.sp ?? 0) / 10 + credits / 10 + (v.cp ?? 0) / 100;
    }
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}

/**
 * Bulk to a numeric weight budget unit (approximate lbs for pick limits).
 * @param {object} entry
 * @returns {number}
 */
export function extractPf2eWeight(entry) {
    const lib = game.ionrift?.library?.system;
    if (lib?.getWeight) return lib.getWeight(entry);
    const bulk = entry.system?.bulk?.value ?? entry.system?.bulk;
    if (bulk === null || bulk === undefined) return 0;
    if (bulk === "L" || bulk === "-") return 0.1;
    const n = Number(bulk);
    return Number.isFinite(n) ? n * 5 : 0;
}

/**
 * @param {object} entry
 * @param {string} slotType
 * @returns {boolean}
 */
export function matchesPf2eSlotType(entry, slotType) {
    const type = entry.type;
    const category = getPf2eCategory(entry);
    const nameLc = (entry.name ?? "").toLowerCase();

    switch (slotType) {
        case "consumable": {
            if (type !== "consumable") return false;
            if (category === "scroll") return false;
            if (category === "ammo") return false;
            return PF2E_CONSUMABLE_CATEGORIES.has(category)
                || /potion|elixir|antidote|serum/i.test(nameLc);
        }
        case "ammo": {
            if (type === "ammo") return true;
            if (type !== "consumable") return false;
            return category === "ammo"
                || /^(arrows?|bolts?|bullets?)\b/i.test(nameLc);
        }
        case "scroll":
            return type === "consumable" && category === "scroll";
        case "mundane": {
            if (type === "treasure" || type === "kit") return true;
            if (type === "equipment" || type === "weapon" || type === "armor" || type === "shield") {
                const rarity = getPf2eRarity(entry);
                return !rarity || rarity === "common";
            }
            return false;
        }
        case "mastercraft":
            return type === "weapon" || type === "armor" || type === "shield";
        default:
            return false;
    }
}

const PF2E_FIXTURE_OR_HARDWARE_RE = new RegExp(
    "^(?:" +
    "lock\\s*\\((?:poor|simple|average|good|superior)\\)|" +
    "manacles\\s*\\((?:poor|simple|average|good|superior)\\)|" +
    "(?:lock|manacles|fetters|door|portcullis|battering\\s+ram|ladder|anvil|spinning\\s+wheel|loom|cart|wagon|carriage|rowboat|galley|sailing\\s+ship|keelboat|longship|airship)\\b" +
    ")",
    "i"
);

/**
 * @param {object} entry
 * @returns {boolean}
 */
export function isPf2eExcludedFromPool(entry) {
    const type = entry.type;
    if (type === "feat" || type === "class" || type === "spell" || type === "action") return true;
    if (type === "background" || type === "ancestry" || type === "heritage") return true;
    if (!entry.name?.trim()) return true;

    if (isPf2eCursedLootEntry(entry)) return true;

    const level = entry.system?.level?.value;
    if (typeof level === "number" && level > 20) return true;

    const category = getPf2eCategory(entry);
    const traits = Array.isArray(entry.system?.traits?.value)
        ? entry.system.traits.value.map(t => String(t).toLowerCase())
        : [];
    if (category === "vehicle" || traits.includes("vehicular") || traits.includes("structure")) {
        return true;
    }

    const rarity = getPf2eRarity(entry);
    const isMundaneCommon = (!rarity || rarity === "common")
        && !traits.includes("magical")
        && !traits.includes("alchemical");
    if (isMundaneCommon && type === "equipment" && PF2E_FIXTURE_OR_HARDWARE_RE.test(entry.name.trim())) {
        return true;
    }

    return false;
}
