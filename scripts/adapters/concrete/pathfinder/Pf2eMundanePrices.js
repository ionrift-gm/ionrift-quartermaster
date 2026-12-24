/**
 * PF2e mundane base-price catalog and coin conversion helpers.
 * Prices are stored in copper pieces (cp) to preserve silver/copper granularity
 * (1 gp = 100 cp, 1 sp = 10 cp).
 */

const PF2E_BASE_ITEM_CP = Object.freeze({
    // Weapons
    club: 10,
    staff: 20,
    quarterstaff: 20,
    bostaff: 20,
    dagger: 20,
    knife: 20,
    clandagger: 200,
    sickle: 20,
    sling: 10,
    dart: 10,
    blowgun: 10,
    whip: 10,
    spear: 10,
    javelin: 10,
    sap: 10,
    katar: 30,
    kama: 100,
    sai: 60,
    kukri: 60,
    starknife: 200,
    nunchaku: 20,
    mace: 100,
    lightmace: 40,
    lighthammer: 30,
    handaxe: 50,
    hatchet: 40,
    shortsword: 90,
    scimitar: 100,
    rapier: 200,
    longsword: 100,
    sword: 100,
    blade: 90,
    saber: 100,
    sabre: 100,
    battleaxe: 100,
    axe: 100,
    warhammer: 100,
    hammer: 100,
    morningstar: 100,
    flail: 80,
    pick: 70,
    lightpick: 40,
    greatpick: 100,
    trident: 100,
    greatsword: 200,
    greataxe: 200,
    maul: 300,
    glaive: 100,
    halberd: 200,
    guisarme: 200,
    ranseur: 200,
    scythe: 200,
    pike: 100,
    longspear: 50,
    polearm: 200,
    greatclub: 100,
    bastardsword: 400,
    katana: 200,
    wakizashi: 100,
    falchion: 300,
    lance: 100,
    shortbow: 300,
    longbow: 600,
    bow: 300,
    compositeshortbow: 1400,
    compositelongbow: 2000,
    crossbow: 300,
    lightcrossbow: 300,
    heavycrossbow: 400,
    handcrossbow: 300,
    pistol: 600,
    duelingpistol: 1200,
    flintlockpistol: 600,
    musket: 700,
    flintlockmusket: 700,
    arquebus: 1000,
    blunderbuss: 1000,
    firearm: 700,
    handwraps: 10,
    handwrapsofmightyblows: 10,
    gauntlet: 20,
    gauntlets: 20,
    // Armor & Shields
    explorersclothing: 10,
    padded: 20,
    paddedarmor: 20,
    leather: 200,
    leatherarmor: 200,
    studdedleather: 300,
    studdedleatherarmor: 300,
    hide: 200,
    hidearmor: 200,
    scalemail: 400,
    chainshirt: 500,
    chainmail: 600,
    chainarmor: 600,
    breastplate: 800,
    splint: 1300,
    splintmail: 1300,
    splintarmor: 1300,
    halfplate: 1800,
    halfplatearmor: 1800,
    fullplate: 3000,
    plate: 3000,
    platearmor: 3000,
    buckler: 100,
    woodenshield: 100,
    steelshield: 200,
    shield: 200,
    towershield: 1000,
    fortressshield: 2000
});

const PF2E_SURFACE_NOUN_CP = Object.freeze({
    smallgoldfigurine: 500,
    smallfigurine: 200,
    cutgemstone: 300,
    glasssphere: 300,
    crown: 300,
    spyglass: 400,
    hourglass: 300,
    manacles: 300,
    saddle: 200,
    barding: 500,
    smallboat: 500,
    brasscompass: 100,
    compass: 100,
    handmirror: 100,
    oldbook: 100,
    wovenrug: 100,
    censer: 100,
    goblet: 100,
    ornaterod: 100,
    helm: 100,
    goggles: 100,
    eyepiece: 100,
    ring: 100,
    pairofrings: 200,
    amulet: 100,
    pendant: 100,
    necklace: 100,
    bracelet: 100,
    anklets: 100,
    circlet: 100,
    badge: 100,
    curio: 100,
    lantern: 70,
    musicalinstrument: 80,
    horn: 80,
    trinket: 50,
    item: 50,
    polishedstone: 50,
    coilofrope: 50,
    carddeck: 50,
    prayerbeads: 50,
    horseshoes: 50,
    leatherbag: 50,
    sealedbottle: 50,
    cloak: 50,
    robe: 50,
    tunic: 50,
    garment: 50,
    hat: 50,
    headband: 50,
    headgear: 50,
    mask: 50,
    gloves: 50,
    boots: 50,
    shoes: 50,
    sandals: 50,
    belt: 50,
    bracers: 50,
    collar: 50,
    epaulets: 50,
    sleeves: 50,
    sealedvial: 50,
    stopperedflask: 50,
    corkedbottle: 50,
    smallphial: 50,
    unidentifiedscroll: 50,
    tattoo: 50,
    implant: 50,
    smallstone: 30,
    crystalfragment: 30,
    inscribedchip: 30,
    etcheddisc: 30,
    quiver: 40,
    leatherpouch: 40,
    beltpouch: 40,
    flaskofoil: 20,
    sealedoiljar: 20,
    stopperedoilflask: 20,
    metalkey: 20,
    smallbell: 20,
    whistle: 20,
    backpack: 20,
    carvedstick: 20,
    woodenstaff: 20,
    candle: 10,
    tallowcandle: 10,
    ironpot: 10,
    broom: 10,
    ammunition: 10
});

const PF2E_SURFACE_PATTERNS_CP = [
    [/\bgold\s+(?:figurine|statuette|idol)\b/i, 500],
    [/\b(?:figurine|statuette|idol)\b/i, 200],
    [/\b(?:full\s*plate)\b/i, 3000],
    [/\b(?:half\s*plate)\b/i, 1800],
    [/\b(?:splint)\b/i, 1300],
    [/\b(?:breastplate)\b/i, 800],
    [/\b(?:chain\s*mail|chainmail)\b/i, 600],
    [/\b(?:chain\s*shirt)\b/i, 500],
    [/\b(?:scale\s*mail)\b/i, 400],
    [/\b(?:studded\s*leather)\b/i, 300],
    [/\b(?:leather|hide)\s*armor\b/i, 200],
    [/\b(?:padded)\s*armor\b/i, 20],
    [/\b(?:fortress\s*shield)\b/i, 2000],
    [/\b(?:tower\s*shield)\b/i, 1000],
    [/\b(?:steel\s*shield)\b/i, 200],
    [/\b(?:wooden\s*shield|buckler)\b/i, 100],
    [/\b(?:handwraps?)\b/i, 10],
    [/\b(?:compass|wayfinder)\b/i, 100],
    [/\b(?:scroll)\b/i, 50],
    [/\b(?:vial|flask|bottle|phial)\b/i, 50],
    [/\b(?:oil)\b/i, 20]
];

function _normalizePriceKey(raw) {
    return String(raw ?? "")
        .toLowerCase()
        .replace(/[-_\s'’]+/g, "")
        .trim();
}

/**
 * Safely extract an integer copper value from PF2e price/coins objects,
 * D&D-shaped `{ value, denomination }`, or numeric GP values.
 *
 * @param {object|number|null|undefined} priceOrCoins
 * @returns {number}
 */
export function pf2eCoinsToCp(priceOrCoins) {
    if (priceOrCoins == null) return 0;
    if (typeof priceOrCoins === "number") {
        return Number.isFinite(priceOrCoins) ? Math.max(0, Math.round(priceOrCoins * 100)) : 0;
    }
    if (typeof priceOrCoins !== "object") return 0;

    if (typeof priceOrCoins.value === "number") {
        const val = Math.max(0, priceOrCoins.value);
        const denom = String(priceOrCoins.denomination ?? "gp").toLowerCase();
        if (denom === "pp") return Math.round(val * 1000);
        if (denom === "sp") return Math.round(val * 10);
        if (denom === "cp") return Math.round(val);
        if (denom === "ep") return Math.round(val * 50);
        return Math.round(val * 100);
    }

    const coins = (priceOrCoins.value && typeof priceOrCoins.value === "object")
        ? priceOrCoins.value
        : priceOrCoins;

    const pp = Number(coins.pp ?? 0) || 0;
    const gp = Number(coins.gp ?? 0) || 0;
    const sp = Number(coins.sp ?? 0) || 0;
    const cp = Number(coins.cp ?? 0) || 0;
    const total = pp * 1000 + gp * 100 + sp * 10 + cp;
    return Number.isFinite(total) ? Math.max(0, Math.round(total)) : 0;
}

/**
 * Convert integer copper pieces into a PF2e `{ gp, sp, cp }` Coins object.
 * Always includes all three keys with non-negative integers.
 *
 * @param {number} totalCp
 * @returns {{ gp: number, sp: number, cp: number }}
 */
export function cpToPf2eCoins(totalCp) {
    const safeCp = Math.max(0, Math.round(Number(totalCp) || 0));
    const gp = Math.floor(safeCp / 100);
    const sp = Math.floor((safeCp % 100) / 10);
    const cp = safeCp % 10;
    return { gp, sp, cp };
}

/**
 * Look up a plausible PF2e mundane base price in `{ gp, sp, cp }` shape.
 *
 * Precedence:
 *   1. Structural `baseItem` ID / normalized `baseItemName` in `PF2E_BASE_ITEM_CP`
 *   2. Masked surface noun / pattern match (`PF2E_SURFACE_NOUN_CP`, `PF2E_SURFACE_PATTERNS_CP`)
 *   3. Structural `type` and `system.category` fallback
 *
 * @param {object} itemMeta
 * @param {string} [baseItemName=""]
 * @returns {{ gp: number, sp: number, cp: number }}
 */
export function lookupPf2eMundaneCoins(itemMeta, baseItemName = "") {
    const baseItemKey = _normalizePriceKey(
        itemMeta?._baseItem || itemMeta?.baseItem || itemMeta?.system?.baseItem
    );
    const surfaceKey = _normalizePriceKey(
        baseItemName || itemMeta?.system?.identification?.unidentified?.name || itemMeta?.name
    );

    if (baseItemKey && Object.prototype.hasOwnProperty.call(PF2E_BASE_ITEM_CP, baseItemKey)) {
        return cpToPf2eCoins(PF2E_BASE_ITEM_CP[baseItemKey]);
    }
    if (surfaceKey && Object.prototype.hasOwnProperty.call(PF2E_BASE_ITEM_CP, surfaceKey)) {
        return cpToPf2eCoins(PF2E_BASE_ITEM_CP[surfaceKey]);
    }

    if (surfaceKey && Object.prototype.hasOwnProperty.call(PF2E_SURFACE_NOUN_CP, surfaceKey)) {
        return cpToPf2eCoins(PF2E_SURFACE_NOUN_CP[surfaceKey]);
    }

    const labelForRegex = String(
        baseItemName || itemMeta?.system?.identification?.unidentified?.name || itemMeta?.name || ""
    );
    for (const [pattern, cp] of PF2E_SURFACE_PATTERNS_CP) {
        if (pattern.test(labelForRegex)) {
            return cpToPf2eCoins(cp);
        }
    }

    const type = String(itemMeta?.type ?? "").toLowerCase();
    const category = String(itemMeta?.system?.category ?? "").toLowerCase();

    if (type === "weapon") return cpToPf2eCoins(100);
    if (type === "armor") return cpToPf2eCoins(300);
    if (type === "shield") return cpToPf2eCoins(200);
    if (type === "backpack") return cpToPf2eCoins(20);
    if (type === "treasure") return cpToPf2eCoins(100);
    if (type === "consumable") {
        if (category === "oil") return cpToPf2eCoins(20);
        if (category === "talisman") return cpToPf2eCoins(30);
        if (category === "ammo") return cpToPf2eCoins(10);
        return cpToPf2eCoins(50);
    }

    return cpToPf2eCoins(50);
}
