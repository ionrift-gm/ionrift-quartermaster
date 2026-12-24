import { QuartermasterItemAdapter } from "../../QuartermasterItemAdapter.js";
import { QM_FEATURES } from "../../../data/QMFeatures.js";
import { MODULE_ID } from "../../../data/moduleId.js";
import {
    extractPf2ePriceGp,
    extractPf2eWeight,
    getPf2eCategory,
    getPf2eRarity,
    isPf2eExcludedFromPool,
    matchesPf2eSlotType,
    normalizePf2eRarityForTier
} from "./PF2ePoolRules.js";
import { PF2eScrollForge } from "./PF2eScrollForge.js";
import { detectPf2eMagical, applyPf2eMask } from "./Pf2eMaskingRules.js";
import { lookupPf2eMundaneCoins } from "./Pf2eMundanePrices.js";

const PF2E_SOURCE_CANDIDATES = [
    "pf2e.equipment-srd",
    "pf2e.consumables-srd",
    "pf2e.equipment",
    "pf2e.consumables",
    "sf2e.equipment",
];

const PF2E_SUPPORTED = new Set([
    QM_FEATURES.LOOT_CACHE,
    QM_FEATURES.SIGNATURE_LEDGER,
    QM_FEATURES.WORKSHOP,
    QM_FEATURES.LATENT_MASKING,
]);

const PF2E_LIB_FEATURES = new Set([
    QM_FEATURES.SCROLL_FORGE,
    QM_FEATURES.SRD_CURSES,
]);

/** Pathfinder 2e: compendium-faithful loot; no QM latent masking or pool compile. */
export class PF2eItemAdapter extends QuartermasterItemAdapter {

    get id() { return "pf2e"; }

    supports(featureId) {
        if (PF2E_SUPPORTED.has(featureId)) return true;
        if (PF2E_LIB_FEATURES.has(featureId)) {
            return game.ionrift?.library?.system?.isSupported?.(featureId) ?? true;
        }
        return false;
    }

    getDefaultLootPoolSources() {
        return PF2E_SOURCE_CANDIDATES.filter(id => game.packs?.get(id));
    }

    getWorkshopItemTypes() {
        return ["weapon", "armor", "shield", "equipment", "consumable", "treasure", "kit"];
    }

    getCompendiumIndexFields() {
        return [
            "name", "type", "img", "flags",
            "system.price", "system.traits", "system.category",
            "system.bulk", "system.level", "system.description"
        ];
    }

    getRarityFromEntry(entry) {
        return getPf2eRarity(entry);
    }

    normalizeRarityForTier(rarity) {
        return normalizePf2eRarityForTier(rarity);
    }

    extractPrice(entry) {
        return extractPf2ePriceGp(entry);
    }

    extractWeight(entry) {
        return extractPf2eWeight(entry);
    }

    matchesSlotType(entry, slotType) {
        return matchesPf2eSlotType(entry, slotType);
    }

    isExcludedFromPool(entry) {
        return isPf2eExcludedFromPool(entry);
    }

    normalizePoolEntry(entry, packId) {
        const category = getPf2eCategory(entry);
        const level = Number(entry.system?.level?.value ?? entry.system?.level ?? entry.level ?? 0) || 0;
        return {
            name: entry.name,
            type: entry.type,
            img: entry.img,
            flags: entry.flags ?? {},
            price: this.extractPrice(entry),
            rarity: this.getRarityFromEntry(entry),
            weight: this.extractWeight(entry),
            level,
            _baseItem: entry.system?.baseItem ?? "",
            subtype: category,
            system: {
                level: { value: level },
                rarity: entry.system?.traits?.rarity ?? entry.system?.rarity,
                category: entry.system?.category,
                bulk: entry.system?.bulk,
                traits: entry.system?.traits
            },
            sourceCompendium: packId,
            _compendiumId: entry._id
        };
    }

    shouldApplyLatentMasking() { return true; }

    detectMagicalForCache(item, ctx = {}) {
        return detectPf2eMagical(item, ctx);
    }

    applyCacheMask(itemData, ctx) {
        applyPf2eMask(itemData, ctx);
    }

    lookupMundanePrice(itemMeta, baseItemName = "") {
        return { value: lookupPf2eMundaneCoins(itemMeta, baseItemName) };
    }

    buildMaskUpdate(item, maskInfo) {
        if (!item || !maskInfo?.isMagical) return null;
        const itemData = typeof item.toObject === "function" ? item.toObject() : foundry.utils.deepClone(item);
        const identifiedName = item.system?.identification?.identified?.name || item.name;
        if (identifiedName && (!itemData.name || identifiedName.length > itemData.name.length)) {
            itemData.name = identifiedName;
        }
        const identifiedDesc = item.system?.identification?.identified?.data?.description?.value;
        if (identifiedDesc && !itemData.flags?.[MODULE_ID]?.latentMagic?.promoted) {
            itemData.system ??= {};
            itemData.system.description ??= {};
            itemData.system.description.value = identifiedDesc;
        }
        if (item.system?.price?.value && itemData.system?.price) {
            const liveGp = (item.system.price.value.gp ?? 0)
                + (item.system.price.value.sp ?? 0) / 10
                + (item.system.price.value.cp ?? 0) / 100
                + (item.system.price.value.pp ?? 0) * 10;
            const srcGp = (itemData.system.price.value?.gp ?? 0)
                + (itemData.system.price.value?.sp ?? 0) / 10
                + (itemData.system.price.value?.cp ?? 0) / 100
                + (itemData.system.price.value?.pp ?? 0) * 10;
            if (liveGp > srcGp) {
                itemData.system.price = foundry.utils.deepClone(item.system.price);
            }
        }
        this.applyCacheMask(itemData, maskInfo);
        const latent = itemData.flags?.[MODULE_ID]?.latentMagic;
        if (!latent) return null;

        const update = {
            _id: item.id ?? itemData._id,
            "system.identification": itemData.system.identification,
            "system.traits.rarity": itemData.system.traits?.rarity ?? "common",
            "system.traits.value": itemData.system.traits?.value ?? [],
            "system.price": itemData.system.price,
            [`flags.${MODULE_ID}.latentMagic`]: latent
        };
        if (latent.originalDescription !== undefined && itemData.system.description?.value !== undefined) {
            update["system.description.value"] = itemData.system.description.value;
        }
        if (latent.originalRunes && itemData.system.runes) {
            update["system.runes"] = itemData.system.runes;
        }
        return update;
    }

    getPowerScoreItemTypes() {
        return new Set(["weapon", "armor", "shield", "equipment"]);
    }

    getEffectiveItemLevel(entry) {
        if (!entry) return 0;
        const explicit = Number(
            entry.system?.level?.value
            ?? entry.system?.level
            ?? entry.level
            ?? entry.flags?.[MODULE_ID]?.latentMagic?.level
            ?? 0
        );
        return Number.isFinite(explicit) ? Math.max(0, explicit) : 0;
    }

    getPowerScoreContribution(item, weights) {
        const lib = game.ionrift?.library?.system;
        if (lib?.getPowerScoreContribution) {
            return lib.getPowerScoreContribution(item, weights);
        }
        return super.getPowerScoreContribution(item, weights);
    }

    /**
     * PF2E-shaped payload for the "Add to Items" fallback (no Item Piles).
     * Emits PF2E's real Item schema so `Item.create` does not reject the
     * document: valid PF2E item type, `system.price.value.{gp}`, `system.bulk`,
     * `system.traits.rarity`.
     */
    buildCacheItemPayload(item, meta = {}) {
        const priceGp = Number(item.price ?? 0) || 0;
        const w = Number(item.weight);
        const bulk = Number.isFinite(w) && w > 0 ? Math.max(0.1, w / 5) : 0;
        return {
            name: item.name,
            type: item.type ?? "treasure",
            img: item.img,
            system: {
                quantity: item.quantity ?? 1,
                price: { value: { gp: priceGp } },
                bulk: { value: bulk },
                traits: { rarity: item.rarity ?? "common" },
                description: {
                    value: `<p>Generated from a ${meta.cacheLabel ?? "loot cache"}.</p>`
                }
            }
        };
    }

    /**
     * PF2E coin drop: single Coin Purse treasure item carrying the total
     * gold value. Individual denominations (pp/gp/sp/cp) roll up into gp
     * for the sidebar fallback; the GM redistributes when moving the
     * purse into a Loot actor or party stash.
     */
    buildCoinItems(result, _meta = {}) {
        const gold = Number(result?.gold) || 0;
        if (gold <= 0) return [];
        return [{
            name: "Coin Purse",
            type: "treasure",
            img: "icons/commodities/currency/coins-assorted-mix-copper-silver-gold.webp",
            system: {
                quantity: 1,
                price: { value: { gp: gold } },
                bulk: { value: 0 },
                description: { value: `<p>${gold} gold pieces in a purse.</p>` }
            }
        }];
    }

    /**
     * PF2E has a native `loot` actor type with dedicated distribute-coins,
     * loot-selected-tokens, and party-stash workflows. When Item Piles is
     * not installed, deploying a cache as a Loot actor is the idiomatic
     * choice on PF2E worlds.
     */
    canCreateLootActor() { return true; }

    getLootActorType() { return "loot"; }

    buildLootActorPayload(result, meta = {}) {
        const label = meta.cacheLabel ?? "Loot Cache";
        const containerName = result?.container?.name ?? label;
        const containerImg = result?.container?.img
            ?? "icons/containers/chest/chest-reinforced-steel.webp";
        const actorName = `Cache: ${label}`;
        const observerPerm = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2;
        return {
            name: actorName,
            type: "loot",
            img: containerImg,
            ownership: { default: observerPerm },
            flags: {
                [MODULE_ID]: {
                    isQuartermasterCache: true
                }
            },
            system: {
                details: {
                    description: {
                        value: `<p>Generated by Quartermaster from a ${label}.</p>`
                    },
                    level: { value: Number(meta.tier) || 0 }
                },
                lootSheetType: "Loot",
                hiddenWhenEmpty: false
            },
            // Prototype token drives the on-canvas token when the actor is
            // dragged onto a scene. Without an explicit texture the token
            // shows Foundry's default silhouette instead of the container.
            prototypeToken: {
                name: containerName,
                texture: { src: containerImg },
                actorLink: false,
                displayName: 50,
                lockRotation: true,
                locked: true,
                sight: { enabled: false }
            }
        };
    }

    /**
     * Populate the loot actor's currency via PF2E's public inventory API.
     * `addCoins` creates the correct SRD-linked treasure items with
     * `category: "coin"`, which the sheet aggregates into the pp/gp/sp/cp row.
     */
    async depositLootActorCurrency(actor, result) {
        const coins = result?.coinage ?? (result?.gold > 0 ? { gp: Number(result.gold) || 0 } : null);
        if (!coins) return;

        const filtered = Object.fromEntries(
            Object.entries(coins).filter(([denom, amount]) => {
                if (!["pp", "gp", "sp", "cp"].includes(denom)) return false;
                return Number(amount) > 0;
            })
        );
        if (Object.keys(filtered).length === 0) return;

        if (typeof actor?.inventory?.addCoins === "function") {
            await actor.inventory.addCoins(filtered);
        } else {
            // Fallback if the PF2E API is unavailable for any reason
            await super.depositLootActorCurrency(actor, result);
        }
    }

    resolvePileItemData(data) {
        if (Array.isArray(data.effects) && data.effects.length > 0) {
            data.effects = [];
        }
        return data;
    }

    buildFallbackPileItem(metaObj) {
        const w = Number(metaObj.weight);
        const priceGp = Number(metaObj.price) || 0;
        // PF2E persists price as a Coins object at system.price.value
        // (system.price.value.gp, .sp, .cp, .pp). The legacy flat shape
        // { value: N, denomination: "gp" } persists but renders as 0 gp
        // on the loot actor sheet.
        return {
            name: metaObj.name,
            type: metaObj.type ?? "treasure",
            img: metaObj.img,
            system: {
                price: { value: { gp: priceGp } },
                bulk: { value: Number.isFinite(w) ? Math.max(0.1, w / 5) : 0.1 }
            }
        };
    }

    normalizeItemData(itemData) {
        const data = foundry.utils.deepClone(itemData);
        data.system = data.system || {};
        if (!data.system.description) {
            data.system.description = { value: `A generic ${data.type}.` };
        }
        return data;
    }

    supportsElectrum() { return false; }

    buildNormalizedPrice(gp) {
        let remainingCp = Math.max(0, Math.round((Number(gp) || 0) * 100));
        const coins = {};
        const gpPart = Math.floor(remainingCp / 100);
        if (gpPart > 0) {
            coins.gp = gpPart;
            remainingCp -= gpPart * 100;
        }
        const spPart = Math.floor(remainingCp / 10);
        if (spPart > 0) {
            coins.sp = spPart;
            remainingCp -= spPart * 10;
        }
        if (remainingCp > 0) {
            coins.cp = remainingCp;
        }
        if (Object.keys(coins).length === 0) {
            coins.gp = 0;
        }
        return { value: coins };
    }

    getTierBudgetBrackets() {
        return {
            1: [
                { min: 10, max: 30 },
                { min: 30, max: 65 },
                { min: 65, max: 110 },
                { min: 110, max: 160 }
            ],
            2: [
                { min: 120, max: 280 },
                { min: 280, max: 500 },
                { min: 500, max: 800 },
                { min: 800, max: 1200 }
            ],
            3: [
                { min: 700, max: 1500 },
                { min: 1500, max: 2800 },
                { min: 2800, max: 4500 },
                { min: 4500, max: 6500 }
            ],
            4: [
                { min: 3000, max: 7000 },
                { min: 7000, max: 13000 },
                { min: 13000, max: 22000 },
                { min: 22000, max: 35000 }
            ]
        };
    }

    getTierGoldDice(tier, fallbackDice) {
        const pf2eDice = { 1: "1d6", 2: "2d6*5", 3: "3d6*25", 4: "4d6*100" };
        return pf2eDice[Number(tier)] ?? fallbackDice;
    }

    getTierBudgetCap(tier, fallbackCap) {
        const pf2eCaps = { 1: 45, 2: 350, 3: 1800, 4: 8000 };
        return pf2eCaps[Number(tier)] ?? fallbackCap;
    }

    getScrollForgeRules() { return PF2eScrollForge; }
}
