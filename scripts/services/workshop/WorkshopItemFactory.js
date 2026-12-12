import { getQuartermasterAdapter } from "../../adapters/getAdapter.js";

export class WorkshopItemFactory {

    /**
     * Normalizes item data to ensure valid prices, weights, and descriptions.
     * @param {Object} itemData Raw item data (from SRD, RollTable, or other source)
     * @returns {Object} Normalized item data ready for creation
     */
    static normalize(itemData) {
        const adapter = getQuartermasterAdapter();
        const data = foundry.utils.deepClone(
            adapter.normalizeItemData(itemData)
        );
        data.system = data.system || {};

        // Price normalization
        const hasPriceValue = data.system.price !== undefined
            && data.system.price !== null
            && !(typeof data.system.price === "object" && (data.system.price.value === undefined || data.system.price.value === null));
        if (!hasPriceValue) {
            const rarity = data.system.rarity ?? data.system.traits?.rarity;
            const inferred = this._inferPrice(data.type, rarity);
            data.system.price = typeof adapter.buildNormalizedPrice === "function"
                ? adapter.buildNormalizedPrice(inferred.value)
                : inferred;
        }

        // Weight normalization
        if ((data.system.weight === undefined || data.system.weight === null) && data.system.bulk === undefined) {
            data.system.weight = this._inferWeight(data.type);
        }

        // Economy adjustment (schema-safe via ionrift-economy adapter)
        const economyModule = globalThis.game?.modules?.get?.("ionrift-economy");
        const economyApi = economyModule?.active
            ? (globalThis.game?.ionrift?.economy ?? economyModule.api)
            : null;
        if (economyApi && data.system.price) {
            if (typeof economyApi.adjustItemPriceData === "function") {
                economyApi.adjustItemPriceData(data, { mode: "loot" });
            } else if (typeof economyApi.adjustPrice === "function" && typeof data.system.price.value === "number") {
                data.system.price.value = economyApi.adjustPrice(data.system.price.value);
            }
        }

        return data;
    }

    /**
     * Infers a default price based on type and rarity.
     * @param {string} type Item type
     * @param {string} rarity Item rarity
     * @returns {Object} { value: number, denomination: string }
     */
    static _inferPrice(type, rarity = "common") {
        let value = 0;
        const denomination = "gp";

        switch (type) {
            case "weapon": value = 5; break;
            case "armor": value = 10; break;
            case "consumable": value = 0.5; break;
            case "loot": value = 0.01; break;
            case "backpack": value = 2; break;
            case "equipment": value = 2; break;
            case "tool": value = 5; break;
            case "spell": value = 0; break;
            case "feat": value = 0; break;
            default: value = 0;
        }

        // Rarity multiplier
        const rarityLower = (rarity || "common").toLowerCase();
        switch (rarityLower) {
            case "uncommon": value *= 10; break;
            case "rare": value *= 100; break;
            case "very rare": value *= 1000; break;
            case "legendary": value *= 10000; break;
        }

        return { value, denomination };
    }

    /**
     * Infers a default weight based on type.
     * @param {string} type Item type
     * @returns {number} Weight in lbs
     */
    static _inferWeight(type) {
        switch (type) {
            case "weapon": return 2;
            case "armor": return 10;
            case "consumable": return 0.5;
            case "loot": return 0.1;
            case "backpack": return 5;
            case "equipment": return 2;
            case "tool": return 3;
            case "spell": return 0;
            case "feat": return 0;
            default: return 0;
        }
    }
}
