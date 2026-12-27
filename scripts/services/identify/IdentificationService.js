import { Logger } from "../../utils/Logger.js";
import { ItemMaskingHelper } from "./ItemMaskingHelper.js";
import { PotionEnrichment } from "../scroll/PotionEnrichment.js";
import { traceIdentify, traceItemFlags } from "./IdentificationTrace.js";
import { MODULE_ID } from "../../data/moduleId.js";

const FLAG_LATENT_MAGIC = "latentMagic";
const FLAG_CURSED_META = "cursedMeta";

/**
 * Identify entry: promote latentMagic / cursedMeta, set system.identified.
 */
export class IdentificationService {

    /**
     * Whether Identify should promote the true poison identity (RAW Potion of Poison).
     * @param {object|null} cursedMeta
     * @param {object|null} latent
     * @param {Item} item
     * @returns {boolean}
     */
    static _shouldRevealPoisonTruth(cursedMeta, latent, item) {
        if (cursedMeta?.identifyRevealsTruth) return true;
        if (cursedMeta?.truthRevealed) return false;
        const lureName = String(cursedMeta?.lureName ?? latent?.originalName ?? "");
        if (/^potion of poison\b/i.test(lureName)) return true;
        const recipeKey = String(item?.flags?.["ionrift-cursewright"]?.recipeKey ?? "");
        if (/poison-potion/i.test(recipeKey)) return true;
        return false;
    }

    /**
     * @param {string} [intent]
     * @returns {"taste"|"focus"|"identify"}
     */
    static _normalizeIntent(intent) {
        if (intent === "taste" || intent === "focus" || intent === "identify") return intent;
        return "identify";
    }

    /**
     * Taste / focus on forge poison: keep healing surface; leave latent poison for Identify.
     * @param {Item} item
     * @param {{ silent?: boolean, intent?: string }} [options]
     * @returns {Promise<{identified: boolean, kind: string}>}
     */
    static async _confirmPoisonLureSurface(item, { silent = false, intent = "taste" } = {}) {
        traceIdentify("identify:poison-lure-surface", { intent, ...traceItemFlags(item) });
        try {
            if (item.system?.identified !== true) {
                await item.update({ "system.identified": true }, { curseBypass: true });
            }
        } catch (err) {
            Logger.error("Quartermaster", `IdentificationService: poison lure surface update failed for ${item.name}:`, err.message);
            return { identified: false, kind: "none", reason: "update-failed" };
        }
        // Enrich healing surface; do not promote poison latent or set truthRevealed.
        const enriched = await PotionEnrichment.enrichIdentifiedItem(item);
        if (enriched === false) {
            return { identified: false, kind: "none", reason: "enrichment-failed" };
        }
        if (!silent) {
            ui.notifications?.info?.(
                game.i18n.format("ionrift-quartermaster.notification.itemIdentified", { name: item.name })
            );
        }
        return { identified: true, kind: "poison-lure-surface" };
    }

    /**
     * Taste / focus on infected stack: healing surface, keep infectedCount (no split).
     * @param {Item} item
     * @param {{ silent?: boolean, intent?: string }} [options]
     * @returns {Promise<{identified: boolean, kind: string, reason?: string}>}
     */
    static async _promoteInfectedHealingSurface(item, { silent = false, intent = "taste" } = {}) {
        const latent = item.getFlag?.(MODULE_ID, FLAG_LATENT_MAGIC) ?? null;
        const healingName = latent?.originalName || item.name;
        traceIdentify("identify:infected-taste-surface", {
            intent,
            healingName,
            infectedCount: item.getFlag?.(MODULE_ID, "infectedCount"),
            ...traceItemFlags(item)
        });
        const updates = {
            "system.identified": true,
            ...(healingName ? { name: healingName } : {}),
            ...(latent?.originalImg ? { img: latent.originalImg } : {}),
            ...(latent?.originalDescription !== undefined
                ? { "system.description.value": latent.originalDescription }
                : {}),
            ...(latent?.originalRarity ? { "system.rarity": latent.originalRarity } : {})
        };
        if (item.type === "consumable") {
            updates["system.attunement"] = "";
        }
        try {
            await item.update(updates, { curseBypass: true });
        } catch (err) {
            Logger.error("Quartermaster", `IdentificationService: infected taste update failed for ${item.name}:`, err.message);
            return { identified: false, kind: "none", reason: "update-failed" };
        }
        const enriched = await PotionEnrichment.enrichIdentifiedItem(item);
        if (enriched === false) {
            return { identified: false, kind: "none", reason: "enrichment-failed" };
        }
        // Do not mark latent.promoted: Identify spell must still be able to split.
        if (!silent) {
            ui.notifications?.info?.(
                game.i18n.format("ionrift-quartermaster.notification.itemIdentified", { name: item.name })
            );
        }
        return { identified: true, kind: "infected-lure-surface" };
    }

    /**
     * Identify an item. Returns a small result object describing what
     * happened. No-op on already-identified items.
     *
     * @param {Item} item
     * @param {object} [options]
     * @param {boolean} [options.silent=false] Skip the user notification.
     * @param {"taste"|"focus"|"identify"} [options.intent="identify"]
     *   taste/focus never reveal Potion of Poison / infected split; identify does.
     * @returns {Promise<{identified: boolean, kind: string, reason?: string}>}
     */
    static async identify(item, { silent = false, intent = "identify" } = {}) {
        const normalizedIntent = IdentificationService._normalizeIntent(intent);
        const allowPoisonTruth = normalizedIntent === "identify";
        traceIdentify("identify:start", { silent, intent: normalizedIntent, ...traceItemFlags(item) });

        if (!game.user.isGM) {
            traceIdentify("identify:abort", { reason: "not-gm" });
            return { identified: false, kind: "none", reason: "not-gm" };
        }
        if (!item) {
            traceIdentify("identify:abort", { reason: "no-item" });
            return { identified: false, kind: "none", reason: "no-item" };
        }

        // Infected stacks: intentional Identify exposes poisoned doses (split)
        // when allowed by the taintedMeta recipe (legacy healing stacks default to true).
        // Must run before the pending-payload abort: surface may already be identified:true.
        const infectedCount = Number(item.getFlag?.(MODULE_ID, "infectedCount") ?? 0) || 0;
        if (infectedCount > 0) {
            const taintedMeta = item.getFlag?.(MODULE_ID, "taintedMeta") ?? null;
            const truthOnIdentify = taintedMeta ? Boolean(taintedMeta.identifyRevealsTruth) : true;
            if (!allowPoisonTruth || !truthOnIdentify) {
                return IdentificationService._promoteInfectedHealingSurface(item, {
                    silent,
                    intent: normalizedIntent
                });
            }
            const reveal = game.ionrift?.cursewright?.infectedStacks?.revealInfectedByIdentify;
            if (typeof reveal === "function") {
                traceIdentify("identify:infected-split", { infectedCount, ...traceItemFlags(item) });
                return reveal.call(game.ionrift.cursewright.infectedStacks, item, { silent });
            }
            Logger.warn("Quartermaster", "IdentificationService: infected stack present but Cursewright InfectedStackManager unavailable.");
            return { identified: false, kind: "none", reason: "infected-handler-missing" };
        }

        const latent = item.getFlag?.(MODULE_ID, FLAG_LATENT_MAGIC) ?? null;
        const cursedMeta = item.getFlag?.(MODULE_ID, FLAG_CURSED_META) ?? null;

        // Taste/focus on forge poison: confirm healing lure; leave poison latent for Identify.
        if (
            !allowPoisonTruth
            && IdentificationService._shouldRevealPoisonTruth(cursedMeta, latent, item)
        ) {
            return IdentificationService._confirmPoisonLureSurface(item, {
                silent,
                intent: normalizedIntent
            });
        }

        const isPf2eFamily = game.system?.id === "pf2e" || game.system?.id === "sf2e";
        const isPf2eUnidentified = isPf2eFamily
            && item.system?.identification?.status === "unidentified";

        const hasUnpromotedLatent = !!(latent && !latent.promoted);
        // Cursed-only means no latentMagic at all. Once a mask is promoted the
        // item is identified, even when Cursewright later writes an inline
        // cursedMeta stub (lureRevealed) without a lure blob.
        const hasCursedOnlyMeta = !!(
            cursedMeta
            && !cursedMeta.lure
            && !latent
            && !cursedMeta.gmRevealed
        );

        const hasPendingPayload = hasUnpromotedLatent
            || (cursedMeta?.lure && item.system?.identified === false)
            || hasCursedOnlyMeta
            || isPf2eUnidentified;
        if (!hasPendingPayload) {
            traceIdentify("identify:abort", { reason: "already-identified", ...traceItemFlags(item) });
            return { identified: false, kind: "none", reason: "already-identified" };
        }

        const revealPoisonTruth = allowPoisonTruth
            && IdentificationService._shouldRevealPoisonTruth(cursedMeta, latent, item);

        traceIdentify("identify:promote", {
            hasUnpromotedLatent,
            hasCursedOnlyMeta,
            revealPoisonTruth,
            forgedFrom: item.flags?.[MODULE_ID]?.forgedFrom ?? null
        });

        const updates = { "system.identified": true };
        let kind = "mundane";
        let displayName = item.name;

        const forgedFrom = item.flags?.[MODULE_ID]?.forgedFrom;
        const hasCurseMeta = !!(
            cursedMeta?.latent
            || cursedMeta?.archetypeId
            || cursedMeta?.lureName
        );
        const isCurseForgeLatent = !!(latent && !latent.promoted && (forgedFrom || hasCurseMeta));

        if (isCurseForgeLatent) {
            // Prefer twin-doc promotion: CurseForge emits a paired identified
            // twin in the forged compendium that holds the true mechanical
            // state (name, magical bonus, activities with damage, properties).
            // Falls back to the latentMagic flag path for items compiled
            // before the twin model landed.
            // Poison family (identifyRevealsTruth): no twin; latent holds poison truth.
            const twin = revealPoisonTruth
                ? null
                : await IdentificationService._resolveIdentifiedTwin(item);
            if (twin) {
                Object.assign(updates, ItemMaskingHelper.buildPromotionPatchFromTwin(item, twin, latent));
                displayName = twin.name ?? latent.originalName ?? item.name;
            } else {
                Object.assign(updates, ItemMaskingHelper.buildPromotionPatch(item.system, latent, item.type, item));
                displayName = latent.originalName ?? item.name;
            }

            if (latent?.activities && Object.keys(latent.activities).length > 0) {
                Object.assign(
                    updates,
                    ItemMaskingHelper.buildActivityPromotionPatch(item, latent.activities)
                );
            }
            kind = revealPoisonTruth ? "poison-truth" : "cursed-lure";
        } else if (latent && !latent.promoted) {
            Object.assign(updates, ItemMaskingHelper.buildPromotionPatch(item.system, latent, item.type, item));
            kind = revealPoisonTruth ? "poison-truth" : "latent-magic";
            displayName = latent.originalName ?? item.name;
        } else if (cursedMeta?.lure && item.system?.identified === false) {
            const lure = cursedMeta.lure;
            Object.assign(updates, ItemMaskingHelper.buildPromotionPatch(item.system, {
                magicalBonus: lure.magicalBonus,
                attunement: lure.attunement,
                properties: lure.properties,
                ...(lure.name ? { originalName: lure.name } : {}),
                ...(lure.description !== undefined ? { originalDescription: lure.description } : {}),
                ...(lure.rarity ? { originalRarity: lure.rarity } : {}),
                ...(lure.img ? { originalImg: lure.img } : {})
            }, item.type));
            kind = "cursed-lure";
            displayName = lure.name ?? item.name;
        } else if (hasCursedOnlyMeta) {
            // Modern Cursewright item: no lure block; curse is tracked on cursedMeta only.
            kind = "cursed-identified";
            displayName = item.name;
        }

        // Consumables carry a "NaN" string in system.attunement from legacy cache placement
        // (StringField coerces numeric NaN → "NaN"). Include the clear in the SAME atomic
        // update as identified=true so there is no render gap where the attunement icon flashes.
        // Wands and rods keep a real attunement requirement.

        // ── PF2e/SF2e-specific promotion ─────────────────────────────
        // PF2e-family items are masked via system.identification.status = "unidentified".
        // On identify, flip it back and restore traits/rarity that QM stashed
        // in latentMagic (PF2e/SF2e don't mask these natively).
        if (isPf2eFamily) {
            updates["system.identification.status"] = "identified";
            if (item.flags?.[MODULE_ID]?.identifyCooldowns && Object.keys(item.flags[MODULE_ID].identifyCooldowns).length) {
                updates[`flags.${MODULE_ID}.identifyCooldowns`] = {};
            }
            if (kind === "mundane" && isPf2eUnidentified) {
                kind = "pf2e-native";
                displayName = item.system?.identification?.identified?.name ?? item.name;
            }
            const identifiedDesc = item.system?.identification?.identified?.data?.description?.value;
            if (!latent?.originalDescription && identifiedDesc && updates["system.description.value"] === undefined) {
                updates["system.description.value"] = identifiedDesc;
            }
        }
        if (isPf2eFamily && latent) {
            if (latent.originalDescription !== undefined && updates["system.description.value"] === undefined) {
                updates["system.description.value"] = latent.originalDescription;
            }
            if (latent.originalRarity) {
                updates["system.traits.rarity"] = latent.originalRarity;
            }
            if (Array.isArray(latent.originalTraits) && latent.originalTraits.length) {
                const currentTraits = item.system?.traits?.value ?? [];
                const asArray = Array.isArray(currentTraits) ? currentTraits : [...currentTraits];
                const restored = [...new Set([...asArray, ...latent.originalTraits])];
                updates["system.traits.value"] = restored;
            }
            if (latent.originalPrice) {
                updates["system.price"] = foundry.utils.deepClone(latent.originalPrice);
            }
            if (latent.originalRunes) {
                updates["system.runes"] = foundry.utils.deepClone(latent.originalRunes);
            }
        }
        if (!ItemMaskingHelper.canRequireAttunement(item.type, item.system)
            || (updates["system.attunement"] ?? item.system?.attunement) === "NaN") {
            updates["system.attunement"] = "";
        }

        try {
            await item.update(updates, { curseBypass: true });
        } catch (err) {
            traceIdentify("identify:abort", { reason: "update-failed", error: err.message });
            Logger.error("Quartermaster", `IdentificationService: update failed for ${item.name}:`, err.message);
            return { identified: false, kind, reason: "update-failed" };
        }

        // Post-identification enrichment for healing potions.
        // Corrects weight, price, description, and MIDI HealActivity
        // unconditionally - these values are not stashed in latentMagic
        // and may be absent or incorrect from the original compendium entry.
        // enrichIdentifiedItem is a no-op for non-healing-potion items.
        // Skip for poison-truth: name/activity are poison, not healing.
        if (kind !== "poison-truth") {
            const enriched = await PotionEnrichment.enrichIdentifiedItem(item);
            if (enriched === false) {
                traceIdentify("identify:abort", { reason: "enrichment-failed", ...traceItemFlags(item) });
                return { identified: false, kind, reason: "enrichment-failed" };
            }
        }

        if (latent) {
            try {
                await item.setFlag(MODULE_ID, FLAG_LATENT_MAGIC, {
                    ...latent,
                    promoted: true
                });
            } catch (err) {
                Logger.warn("Quartermaster", `IdentificationService: failed to mark latentMagic promoted on ${item.name}:`, err.message);
            }

            if (isCurseForgeLatent && latent?.activities && Object.keys(latent.activities).length > 0) {
                await IdentificationService._retryActivityPromotion(item, latent.activities);
                if (!IdentificationService._itemActivitiesHaveDamageFormula(item)) {
                    const migrator = game.ionrift?.cursewright?.migrator;
                    if (migrator?._ensureIdentifiedActivities) {
                        await migrator._ensureIdentifiedActivities(item);
                    }
                }
                if (!IdentificationService._itemActivitiesHaveDamageFormula(item)) {
                    await IdentificationService._retryActivityPromotion(item, latent.activities);
                }
                if (!IdentificationService._itemActivitiesHaveDamageFormula(item)) {
                    await IdentificationService._promoteActivityDamageModels(item, latent.activities);
                }
                if (!IdentificationService._itemActivitiesHaveDamageFormula(item)) {
                    await IdentificationService._promoteActivitiesViaDnd5eApi(item, latent.activities);
                }
            }

            // Clear IP canStack restriction after identification.
            // Masked scrolls get canStack:"no" to prevent conflation of
            // different spells sharing the name "Unidentified Scroll".
            // Once identified, each scroll has a unique name ("Spell Scroll:
            // Cure Wounds") and normal IP stacking by name should resume.
            const ipCanStack = item.flags?.["item-piles"]?.item?.canStack;
            if (ipCanStack === "no") {
                try {
                    await item.update(
                        { "flags.item-piles.item.canStack": "yes" },
                        { curseBypass: true }
                    );
                } catch (err) {
                    Logger.warn("Quartermaster", `IdentificationService: failed to clear canStack on ${item.name}:`, err.message);
                }
            }

            // §5b: After clearing canStack, attempt to merge this newly-
            // identified item into any existing same-named stack in the
            // actor's inventory (scrolls, potions, anything with latentMagic).
            item = await IdentificationService._tryMergeIdentifiedStack(item);
        }

        // For CurseForge lures (latentMagic + forgedFrom + cursedMeta), the
        // BlueprintRegistry.registerItemBlueprint called from the createItem hook
        // asynchronously unsets the inline cursedMeta flag and lifts it into
        // BlueprintStore. That async lift races with identify - by the time
        // identify's own awaits (update, setFlag) yield, the lift may have
        // completed and the inline flag is gone.
        //
        // Re-set the inline flag here from the snapshot taken at identify-start
        // so callers see cursedMeta immediately on the document after identify()
        // resolves. This does NOT interfere with the hasCursedOnlyMeta.gmRevealed
        // branch below - that path only runs when !isCurseForgeLatent.
        // _onLureRevealed (async hook) subsequently writes { ...cursedMeta, lureRevealed: true }
        // which correctly extends the restored inline value.
        if (isCurseForgeLatent && cursedMeta) {
            const liveCursedMeta = item.getFlag?.(MODULE_ID, FLAG_CURSED_META);
            if (!liveCursedMeta) {
                try {
                    await item.setFlag(MODULE_ID, FLAG_CURSED_META, cursedMeta);
                } catch (err) {
                    Logger.warn("Quartermaster", `IdentificationService: failed to restore cursedMeta on ${item.name}:`, err.message);
                }
            }
        }

        if (kind === "poison-truth") {
            try {
                // The blueprint lift often clears the inline flag before Identify
                // runs. Stamp the instance fields anyway so truthRevealed survives.
                const live = item.getFlag?.(MODULE_ID, FLAG_CURSED_META) ?? cursedMeta ?? {};
                // Keep a durable instance stub even if BlueprintRegistry later lifts
                // shared recipe fields into BlueprintStore.
                await item.setFlag(MODULE_ID, FLAG_CURSED_META, {
                    ...live,
                    identifyRevealsTruth: true,
                    truthRevealed: true
                });
                const afterLift = item.getFlag?.(MODULE_ID, FLAG_CURSED_META);
                if (!afterLift?.truthRevealed) {
                    await item.setFlag(MODULE_ID, FLAG_CURSED_META, {
                        ...(afterLift ?? {}),
                        identifyRevealsTruth: true,
                        truthRevealed: true
                    });
                }
            } catch (err) {
                Logger.warn("Quartermaster", `IdentificationService: failed to mark truthRevealed on ${item.name}:`, err.message);
            }
        }

        // Promoting latentMagic leaves lure-less cursedMeta matching the
        // cursed-only check, which would keep the item pending for a second
        // identify. Settle gmRevealed in this pass instead.
        const settlesCurseReveal = hasUnpromotedLatent
            && !!cursedMeta
            && !cursedMeta.lure
            && !cursedMeta.gmRevealed;

        if (hasCursedOnlyMeta || settlesCurseReveal) {
            const liveCursedMeta = item.getFlag?.(MODULE_ID, FLAG_CURSED_META) ?? cursedMeta;
            try {
                await item.setFlag(MODULE_ID, FLAG_CURSED_META, { ...liveCursedMeta, gmRevealed: true });
            } catch (err) {
                Logger.warn("Quartermaster", `IdentificationService: failed to mark cursedMeta gmRevealed on ${item.name}:`, err.message);
            }
            // Curse Forge lures already announce the active lure; SRD curse stamps do not.
            if (!silent && (hasCursedOnlyMeta || !isCurseForgeLatent)) {
                const curseName = cursedMeta.curse?.name
                    ?? game.i18n.localize("ionrift-quartermaster.curse.unknownCurse");
                const tier = cursedMeta.tier ?? 1;
                ui.notifications.warn(
                    game.i18n.format("ionrift-quartermaster.notification.itemCursedGmNotice", {
                        name: item.name,
                        tier,
                        curseName
                    }),
                    { permanent: false }
                );
            }
        }

        if (!silent && kind !== "cursed-identified") {
            const actorName = item.parent?.name
                ?? game.i18n.localize("ionrift-quartermaster.notification.unknownHolder");
            let key = "ionrift-quartermaster.notification.itemIdentifiedForActor";
            if (kind === "cursed-lure") {
                key = "ionrift-quartermaster.notification.itemIdentifiedForActorLureActive";
            } else if (kind === "poison-truth") {
                key = "ionrift-quartermaster.notification.itemIdentifiedForActorPoisonTruth";
            }
            ui.notifications.info(game.i18n.format(key, { displayName, actorName }));
        }

        Hooks.callAll(`${MODULE_ID}.itemIdentified`, item, { kind, cursedMeta });

        Logger.info("Quartermaster", `IdentificationService: ${kind} -> "${item.name}".`);
        traceIdentify("identify:done", { kind, displayName, ...traceItemFlags(item) });
        return { identified: true, kind };
    }

    /** @param {Item} item @param {object} [options] */
    static taste(item, options = {}) {
        return IdentificationService.identify(item, { ...options, intent: "taste" });
    }

    /** @param {Item} item @param {object} [options] */
    static focus(item, options = {}) {
        return IdentificationService.identify(item, { ...options, intent: "focus" });
    }

    /**
     * Resolve the identified-twin compendium doc for a CurseForge-minted
     * item. Routed through the public Cursewright API so QM stays free of
     * direct cross-module file imports.
     *
     * Returns null when:
     *   - Cursewright isn't loaded
     *   - The item is a deceptive single-use (no twin emitted)
     *   - The forged pack was deleted manually
     *   - The recipe key is missing (legacy item from a pre-twin compile)
     *
     * @param {Item} item
     * @returns {Promise<Item|null>}
     */
    static async _resolveIdentifiedTwin(item) {
        const forge = game.ionrift?.cursewright?.forge;
        if (!forge || typeof forge.findIdentifiedTwin !== "function") return null;
        try {
            return await forge.findIdentifiedTwin(item);
        } catch (err) {
            Logger.warn("Quartermaster", `IdentificationService: twin lookup failed for "${item.name}":`, err.message);
            return null;
        }
    }

    /**
     * Query whether an item has any stashed identification payload
     * (latent magic or a cursed lure). Used by guards to recognise
     * items that must route through this service.
     *
     * @param {Item} item
     * @returns {boolean}
     */
    static hasLatentPayload(item) {
        if (!item) return false;
        const latent = item.getFlag?.(MODULE_ID, FLAG_LATENT_MAGIC);
        const cursedMeta = item.getFlag?.(MODULE_ID, FLAG_CURSED_META);
        return !!(latent || cursedMeta);
    }

    /**
     * Whether `identify()` would promote or reveal a pending payload.
     * Used by IdentificationGuard to route GM wand clicks.
     *
     * @param {Item} item
     * @returns {boolean}
     */
    static hasPendingIdentification(item) {
        if (!item) return false;
        const infectedCount = Number(item.getFlag?.(MODULE_ID, "infectedCount") ?? 0) || 0;
        if (infectedCount > 0) return true;

        const latent = item.getFlag?.(MODULE_ID, FLAG_LATENT_MAGIC) ?? null;
        const cursedMeta = item.getFlag?.(MODULE_ID, FLAG_CURSED_META) ?? null;

        const hasUnpromotedLatent = !!(latent && !latent.promoted);
        // Cursed-only means no latentMagic at all. Once a mask is promoted the
        // item is identified, even when Cursewright later writes an inline
        // cursedMeta stub (lureRevealed) without a lure blob.
        const hasCursedOnlyMeta = !!(
            cursedMeta
            && !cursedMeta.lure
            && !latent
            && !cursedMeta.gmRevealed
        );

        return hasUnpromotedLatent
            || (cursedMeta?.lure && item.system?.identified === false)
            || hasCursedOnlyMeta;
    }

    /**
     * Read-only summary of an item's latent identification state.
     * Intended for sibling modules (civics/shop appraisal, etc.) that
     * need to know the *real* price or rarity without calling `identify`.
     *
     * Returns null for items with no Quartermaster-managed payload.
     *
     * Shape:
     *   {
     *     kind: "latent-magic" | "cursed-lure" | "mundane",
     *     identified: boolean,
     *     originalPrice: { value, denomination } | null,
     *     originalRarity: string | null,
     *     originalName: string | null,
     *     mintBatch: string | null
     *   }
     *
     * @param {Item} item
     * @returns {object|null}
     */
    static getLatentSummary(item) {
        if (!item) return null;
        const flags = item.flags?.[MODULE_ID] ?? {};
        const latent = flags.latentMagic ?? null;
        const cursedMeta = flags.cursedMeta ?? null;
        const mintBatch = flags.mintBatch ?? null;

        if (!latent && !cursedMeta && !mintBatch) return null;

        const forgedFrom = flags.forgedFrom;
        let kind = "mundane";
        if (latent && forgedFrom) kind = "cursed-lure";
        else if (latent) kind = "latent-magic";
        else if (cursedMeta) kind = "cursed-lure";

        const originalPrice = latent?.originalPrice
            ?? cursedMeta?.lure?.price
            ?? null;
        const originalRarity = latent?.originalRarity
            ?? cursedMeta?.lure?.rarity
            ?? null;
        const originalName = latent?.originalName
            ?? cursedMeta?.lure?.name
            ?? cursedMeta?.lureName
            ?? null;

        return {
            kind,
            identified: item.system?.identified !== false,
            originalPrice,
            originalRarity,
            originalName,
            mintBatch
        };
    }

    /**
     * After an item is identified its name is restored (e.g. "Spell Scroll:
     * Cure Wounds" or "Potion of Healing"). If the owning actor already
     * holds another stack with that exact name, merge this item's quantity
     * into it and delete this item.
     *
     * `infectedCount` is summed onto the target before delete. Without that
     * step the freshly-identified stack's poison count is destroyed when
     * the source is deleted, leaving an understated count on the merged row.
     *
     * Only runs on actor-owned items; pile items are left alone.
     *
     * @param {Item} item  The freshly-identified item.
     * @returns {Promise<Item>} The document that should be treated as identified.
     */
    static _STACKABLE_IDENTIFY_TYPES = new Set(["consumable", "loot", "treasure"]);

    static async _tryMergeIdentifiedStack(item) {
        const actor = item?.parent;
        if (!actor || actor.documentName !== "Actor") return item;
        if (!IdentificationService._STACKABLE_IDENTIFY_TYPES.has(item.type)) return item;
        const resolvedName = item._source?.name ?? item.name;
        const siblings = actor.items.filter(
            (i) =>
                i.id !== item.id
                && i.type === item.type
                && (i._source?.name ?? i.name) === resolvedName
                && i.system?.identified !== false
                && i.system?.identification?.status !== "unidentified"
                && !IdentificationService.hasPendingIdentification(i)
        );
        if (!siblings.length) return item;
        const target = siblings[0];
        const myTainted  = item.getFlag?.(MODULE_ID, "taintedMeta") ?? null;
        const tgtTainted = target.getFlag?.(MODULE_ID, "taintedMeta") ?? null;
        if (
            myTainted?.recipeKey
            && tgtTainted?.recipeKey
            && myTainted.recipeKey !== tgtTainted.recipeKey
        ) {
            return item;
        }
        const myQty       = item.system?.quantity ?? 1;
        const tgtQty      = target.system?.quantity ?? 1;
        const myInfected  = Number(item.getFlag?.(MODULE_ID, "infectedCount") ?? 0) || 0;
        const tgtInfected = Number(target.getFlag?.(MODULE_ID, "infectedCount") ?? 0) || 0;
        const sumInfected = myInfected + tgtInfected;

        const targetEnriched = await PotionEnrichment.enrichIdentifiedItem(target);
        if (targetEnriched === false) {
            Logger.warn(
                "Quartermaster",
                `IdentificationService: skipped stack merge for "${resolvedName}" because the target stack could not be enriched.`
            );
            return item;
        }

        const updates = { "system.quantity": tgtQty + myQty };
        if (sumInfected > 0) {
            updates[`flags.${MODULE_ID}.infectedCount`] = sumInfected;
        }
        if (sumInfected > 0 && (myTainted || tgtTainted) && !tgtTainted) {
            updates[`flags.${MODULE_ID}.taintedMeta`] = myTainted;
        }

        try {
            await target.update(updates, { curseBypass: true });
            await item.delete({ curseBypass: true });
            Logger.info(
                "Quartermaster",
                `IdentificationService: merged "${resolvedName}" (qty +${myQty}, infected +${myInfected} → ${sumInfected}) into existing stack.`
            );
            return target;
        } catch (err) {
            Logger.warn(
                "Quartermaster",
                `IdentificationService: stack merge failed for "${resolvedName}":`,
                err.message
            );
        }
        return item;
    }

    /**
     * Whether any weapon activity on the item carries a damage formula.
     *
     * @param {Item} item
     * @returns {boolean}
     */
    static _activityDamageFormula(act) {
        if (!act) return null;

        const parts = act.damage?.parts;
        if (parts) {
            const list = typeof parts[Symbol.iterator] === "function"
                ? [...parts]
                : (typeof parts.values === "function" ? [...parts.values()] : Object.values(parts));
            const formula = list[0]?.formula ?? list[0]?.getFormula?.();
            if (formula) return formula;
            if (list[0]?.number != null && list[0]?.denomination != null) {
                return `${list[0].number}d${list[0].denomination}`;
            }
        }

        const base = act.damage?.base;
        if (base?.number != null && base?.denomination != null) {
            return `${base.number}d${base.denomination}`;
        }

        const plain = act.toObject?.() ?? act;
        const plainParts = plain?.damage?.parts;
        if (Array.isArray(plainParts) && plainParts[0]?.formula) return plainParts[0].formula;
        const plainBase = plain?.damage?.base;
        if (plainBase?.number != null && plainBase?.denomination != null) {
            return `${plainBase.number}d${plainBase.denomination}`;
        }
        return plain?.damage?.formula ?? null;
    }

    static _itemActivitiesHaveDamageFormula(item) {
        const acts = item?.system?.activities ?? {};
        const list = typeof acts.values === "function"
            ? [...acts.values()]
            : Object.values(acts);
        return list.some((act) => !!IdentificationService._activityDamageFormula(act));
    }

    /**
     * Second-pass activity promotion when a single atomic identify update
     * leaves activities present but without damage parts (MappingField race).
     *
     * @param {Item} item
     * @param {object} latentActivities
     * @returns {Promise<void>}
     */
    static async _retryActivityPromotion(item, latentActivities) {
        if (IdentificationService._itemActivitiesHaveDamageFormula(item)) return;

        const deletePatch = {};
        const acts = item.system?.activities ?? {};
        const liveIds = typeof acts.keys === "function" ? [...acts.keys()] : Object.keys(acts);
        for (const id of liveIds) {
            deletePatch[`system.activities.-=${id}`] = null;
        }

        try {
            if (Object.keys(deletePatch).length) {
                await item.update(deletePatch, { curseBypass: true });
            }

            const addPatch = ItemMaskingHelper.buildActivityPromotionPatch(item, latentActivities);
            if (Object.keys(addPatch).length) {
                await item.update(addPatch, { curseBypass: true });
            }

            if (IdentificationService._itemActivitiesHaveDamageFormula(item)) return;

            const partsPatch = {};
            const basePatch = {};
            for (const [id, act] of Object.entries(latentActivities)) {
                const formula = act?.damage?.parts?.[0]?.formula;
                const normalizedPart = ItemMaskingHelper._normalizeDamagePart(
                    act?.damage?.parts?.[0] ?? null
                );
                if (normalizedPart) {
                    partsPatch[`system.activities.${id}.damage.parts`] = [normalizedPart];
                } else if (formula) {
                    partsPatch[`system.activities.${id}.damage.parts`] = foundry.utils.deepClone(act.damage.parts);
                }
                const match = formula ? String(formula).match(/^(\d+)d(\d+)$/i) : null;
                if (match) {
                    basePatch[`system.activities.${id}.damage.parts.0.number`] = Number(match[1]);
                    basePatch[`system.activities.${id}.damage.parts.0.denomination`] = Number(match[2]);
                } else if (normalizedPart?.number != null && normalizedPart?.denomination != null) {
                    basePatch[`system.activities.${id}.damage.parts.0.number`] = normalizedPart.number;
                    basePatch[`system.activities.${id}.damage.parts.0.denomination`] = normalizedPart.denomination;
                } else if (act?.damage?.base?.number != null && act?.damage?.base?.denomination != null) {
                    basePatch[`system.activities.${id}.damage.base.number`] = act.damage.base.number;
                    basePatch[`system.activities.${id}.damage.base.denomination`] = act.damage.base.denomination;
                }
            }
            if (Object.keys(partsPatch).length) {
                await item.update(partsPatch, { curseBypass: true });
            }
            if (!IdentificationService._itemActivitiesHaveDamageFormula(item) && Object.keys(basePatch).length) {
                await item.update(basePatch, { curseBypass: true });
            }

            if (!IdentificationService._itemActivitiesHaveDamageFormula(item)) {
                await IdentificationService._promoteActivityDamageModels(item, latentActivities);
            }
            if (!IdentificationService._itemActivitiesHaveDamageFormula(item)) {
                await IdentificationService._promoteActivitiesViaDnd5eApi(item, latentActivities);
            }
        } catch (err) {
            Logger.warn(
                "Quartermaster",
                `IdentificationService: activity retry failed for ${item.name}:`,
                err.message
            );
        }
    }

    /**
     * Last-resort promotion via live Activity documents when flat item.update
     * keys leave a shell activity without damage on dnd5e MappingField rows.
     *
     * @param {Item} item
     * @param {object} latentActivities
     * @returns {Promise<void>}
     */
    static async _promoteActivityDamageModels(item, latentActivities) {
        const acts = item.system?.activities;
        if (!acts || typeof acts.get !== "function") return;

        for (const [id, latentAct] of Object.entries(latentActivities ?? {})) {
            let liveAct = acts.get(id);
            if (!liveAct && latentAct?.name) {
                liveAct = [...acts].find((row) => row?.name === latentAct.name) ?? null;
            }
            if (!liveAct?.update) continue;

            const damage = foundry.utils.deepClone(
                ItemMaskingHelper._normalizeActivityForPromotion(latentAct).damage ?? {}
            );
            const formula = IdentificationService._activityDamageFormula(latentAct);
            const match = formula ? String(formula).match(/^(\d+)d(\d+)$/i) : null;
            if (match && !damage.parts?.[0]?.number) {
                damage.parts = [
                    ItemMaskingHelper._normalizeDamagePart({
                        ...(damage.parts?.[0] ?? {}),
                        formula
                    })
                ];
            }
            if (!damage.parts?.length && formula) {
                damage.parts = [
                    ItemMaskingHelper._normalizeDamagePart({ formula, types: ["slashing"] })
                ];
            }

            try {
                await liveAct.update({ damage });
            } catch (err) {
                Logger.warn(
                    "Quartermaster",
                    `IdentificationService: activity model update failed for ${item.name}:`,
                    err.message
                );
            }
        }
    }

    /**
     * Last-resort promotion through dnd5e Item.createActivity / updateActivity
     * when flat MappingField patches leave a shell row without damage.
     *
     * @param {Item} item
     * @param {object} latentActivities
     * @returns {Promise<void>}
     */
    static async _promoteActivitiesViaDnd5eApi(item, latentActivities) {
        if (!item?.system?.activities) return;
        if (typeof item.createActivity !== "function") return;

        for (const [id, latentAct] of Object.entries(latentActivities ?? {})) {
            const targetFormula = IdentificationService._activityDamageFormula(latentAct);
            if (!targetFormula) continue;

            const acts = item.system.activities;
            let liveAct = acts.get?.(id) ?? null;
            if (!liveAct && latentAct?.name) {
                liveAct = [...acts].find((row) => row?.name === latentAct.name) ?? null;
            }

            const liveFormula = IdentificationService._activityDamageFormula(liveAct);
            if (liveFormula === targetFormula) continue;

            const normalizedAct = ItemMaskingHelper._normalizeActivityForPromotion(latentAct);
            const damage = foundry.utils.deepClone(normalizedAct.damage ?? {});

            if (liveAct && typeof item.updateActivity === "function") {
                try {
                    await item.updateActivity(liveAct.id, {
                        name: latentAct.name ?? liveAct.name,
                        type: latentAct.type ?? "attack",
                        damage
                    });
                    continue;
                } catch (err) {
                    Logger.warn(
                        "Quartermaster",
                        `IdentificationService: updateActivity failed for ${item.name}:`,
                        err.message
                    );
                }
            }

            if (liveAct && typeof item.deleteActivity === "function") {
                try {
                    await item.deleteActivity(liveAct.id);
                } catch (err) {
                    Logger.warn(
                        "Quartermaster",
                        `IdentificationService: deleteActivity failed for ${item.name}:`,
                        err.message
                    );
                }
            }

            const createData = ItemMaskingHelper._normalizeActivityForPromotion(latentAct);
            delete createData._id;
            delete createData.id;

            try {
                await item.createActivity(createData.type, createData, { renderSheet: false });
            } catch (err) {
                Logger.warn(
                    "Quartermaster",
                    `IdentificationService: createActivity failed for ${item.name}:`,
                    err.message
                );
            }
        }
    }
}
