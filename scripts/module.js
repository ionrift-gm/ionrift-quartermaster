import { WorkshopApp } from "./apps/workshop/WorkshopApp.js";
import { CacheGeneratorApp } from "./apps/cache/CacheGeneratorApp.js";
import { CacheGenerator } from "./services/cache/CacheGenerator.js";

import { IdentificationService } from "./services/identify/IdentificationService.js";
import { IdentificationGuard } from "./services/identify/IdentificationGuard.js";
import { Pf2eIdentifyCooldownService } from "./services/identify/Pf2eIdentifyCooldownService.js";
import { PriceMasker } from "./services/identify/PriceMasker.js";
import { PriceInjector } from "./services/ui/PriceInjector.js";
import { GmMystificationHintInjector } from "./services/ui/GmMystificationHintInjector.js";
import { SignatureLedger } from "./services/progression/SignatureLedger.js";
import { ItemPoolResolver } from "./services/loot/ItemPoolResolver.js";
import { LootPoolCompiler } from "./services/loot/LootPoolCompiler.js";
import { ScrollForge } from "./services/scroll/ScrollForge.js";
import { SrdCurseAdapter } from "./services/curse/SrdCurseAdapter.js";
import { getCurseAdapter } from "./services/curse/getCurseAdapter.js";
import { ItemMaskingHelper } from "./services/identify/ItemMaskingHelper.js";
import { CacheConverterService } from "./services/cache/CacheConverterService.js";
import { StandalonePoolRegistry } from "./services/loot/StandalonePoolRegistry.js";
import { TerrainDataRegistry } from "./services/loot/TerrainDataRegistry.js";
import { registerQuartermasterSettings } from "./services/settings/SettingsRegistrar.js";

import { ContentPackLoader } from "./services/packs/ContentPackLoader.js";
import { ContentPackCompiler } from "./services/packs/ContentPackCompiler.js";
import { OverlayItemMaterialiser } from "./services/packs/OverlayItemMaterialiser.js";
import { Logger, MODULE_LABEL } from "./utils/Logger.js";
import { MODULE_ID } from "./data/moduleId.js";
import { QM_FEATURES } from "./data/QMFeatures.js";
import { getQuartermasterAdapter } from "./adapters/getAdapter.js";
import { createQuartermasterContext } from "./composition/createQuartermasterContext.js";

/**
 * Drop loot-pool sources that must not feed cache generation (e.g. Respite activity items).
 */
async function migrateLootPoolSources() {
    if (!game.user.isGM) return;
    try {
        const raw = game.settings.get(MODULE_ID, "lootPoolSources");
        const sources = JSON.parse(raw);
        if (!Array.isArray(sources)) return;
        const filtered = sources.filter(id => !ItemPoolResolver.LOOT_POOL_EXCLUDED_PACKS.has(id));
        if (filtered.length === sources.length) return;
        await game.settings.set(MODULE_ID, "lootPoolSources", JSON.stringify(filtered));
        Logger.log(MODULE_LABEL,
            "Removed excluded compendiums from loot pool sources. Use ionrift-respite.respite-cache-utility for camp utility loot.");
    } catch {
        /* ignore unparseable setting */
    }
}

/**
 * Replace factory-default dnd5e loot sources when the active system is not dnd5e.
 */
async function migrateDefaultLootPoolSources() {
    if (!game.user.isGM) return;
    const adapter = game.ionrift?.quartermaster?.adapter;
    if (!adapter || adapter.id === "dnd5e") return;
    try {
        const raw = game.settings.get(MODULE_ID, "lootPoolSources");
        const sources = JSON.parse(raw);
        if (!Array.isArray(sources)) return;
        const dnd5eDefaults = ["dnd5e.items", "dnd5e.tradegoods"];
        const stillOnDnd5eDefaults = dnd5eDefaults.every(id => sources.includes(id));
        if (!stillOnDnd5eDefaults) return;

        let next = adapter.getDefaultLootPoolSources();
        if (!next.length) {
            const stripped = sources.filter(id =>
                id !== "dnd5e.items"
                && id !== "dnd5e.tradegoods"
                && id !== "world.ionrift-forged-scrolls"
                && Boolean(game.packs?.get(id))
            );
            if (stripped.length > 0) {
                next = stripped;
            } else {
                const available = ItemPoolResolver.listAvailableCompendiums()
                    .filter(p => p.id !== "world.items");
                const preferred = available.filter(p => {
                    if (p.recommended) return true;
                    const testString = `${p.id} ${p.collection ?? ""} ${p.metadata?.id ?? ""} ${p.metadata?.name ?? ""} ${p.label ?? ""}`;
                    return /\b(equipment|items|gear|loot|treasure|armory|weapons|armor)\b/i.test(testString);
                });
                next = (preferred.length > 0 ? preferred : available).map(p => p.id);
            }
        }
        if (JSON.stringify(next) === JSON.stringify(sources)) return;
        await game.settings.set(MODULE_ID, "lootPoolSources", JSON.stringify(next));
        Logger.log(MODULE_LABEL,
            `Loot pool sources updated for ${adapter.id}: ${next.length ? next.join(", ") : "(none)"}`);
    } catch {
        /* ignore unparseable setting */
    }
}

/**
 * Hash-gated loot pool compile on world load. Runs after overlay materialisation
 * so auto-registered world.quartermaster-* sources do not false-flag staleness.
 *
 * Compiler version bumps do not auto-recompile. They leave the pool stale so the
 * Forge badge and Cache Generator pip prompt a deliberate recompile.
 */
async function runLootPoolCompilerBoot() {
    const adapter = game.ionrift?.quartermaster?.adapter;
    if (!game.user.isGM || !adapter?.supports(QM_FEATURES.LOOT_POOL_COMPILE)) return;
    try {
        await migrateLootPoolSources();
        const { LootPoolCompiler } = await import("./services/loot/LootPoolCompiler.js");
        const { refreshForgeAlertBadge } = await import("./services/settings/SettingsPanelLayout.js");

        const statusBefore = LootPoolCompiler.getStatus();
        const metaBefore   = LootPoolCompiler.getCompiledMeta();
        const versionStale = (metaBefore?.compilerVersion ?? 0) < LootPoolCompiler.COMPILER_VERSION;

        const shouldAutoCompile = statusBefore === "never"
            || statusBefore === "error"
            || (statusBefore === "stale" && !versionStale);

        if (shouldAutoCompile) {
            try {
                await LootPoolCompiler.compile();
            } catch (err) {
                Logger.error(MODULE_LABEL, "LootPoolCompiler boot compile failed:", err);
            }
        } else if (versionStale) {
            Logger.log(MODULE_LABEL,
                "LootPoolCompiler: compiler version stale; open Compendium Forge to recompile.");
        }

        refreshForgeAlertBadge();
    } catch (err) {
        Logger.error(MODULE_LABEL, "LootPoolCompiler import failed:", err);
    }
}



Hooks.once('init', async () => {
    const version = game.modules.get(MODULE_ID)?.version ?? "unknown";
    Logger.info(MODULE_LABEL, `v${version} | Initializing.`);

    const ctx = createQuartermasterContext();

    game.modules.get(MODULE_ID).api = {
        items:       ctx.items,
        cache:       ctx.cache,
        ledger:      ctx.ledger,
        seeder:      ctx.seeder,
        advisor:     ctx.advisor,
        scrollForge: ctx.scrollForge,
    };

    const { CompendiumForgeApp } = await import("./apps/forge/CompendiumForgeApp.js");
    registerQuartermasterSettings({ CompendiumForgeApp });

    Hooks.on("ionrift.collectBugReport", (builder, { context } = {}) => {
        if (context !== "quartermaster-loot-pool-compile") return;
        const meta = LootPoolCompiler.getCompiledMeta();
        builder.attach("quartermaster", {
            compileStatus:    LootPoolCompiler.getStatus(),
            compiledMeta:     meta,
            skippedItems:     meta?.skippedItems ?? [],
            skippedCount:     meta?.skippedCount ?? 0,
            lootPoolSources:  ItemPoolResolver.getEnabledSources(),
            compilerVersion:  LootPoolCompiler.COMPILER_VERSION,
        });
    });

    // ── Custom terrain import listeners ───────────────────────────────
    Hooks.on("ionrift.terrainImported", (data) => {
        if (!game.user.isGM) return;
        const qmData = data.modules?.quartermaster;
        if (!qmData) return;
        try {
            const stored = game.settings.get(MODULE_ID, "importedTerrainData") ?? {};
            stored[data.id] = qmData;
            game.settings.set(MODULE_ID, "importedTerrainData", stored);
            TerrainDataRegistry.register({ id: data.id, ...qmData });
        } catch (e) {
            Logger.warn(MODULE_LABEL, `Failed to store imported terrain QM data for "${data.id}":`, e);
        }
    });

    Hooks.on("ionrift.terrainRemoved", (id) => {
        if (!game.user.isGM) return;
        try {
            const stored = game.settings.get(MODULE_ID, "importedTerrainData") ?? {};
            delete stored[id];
            game.settings.set(MODULE_ID, "importedTerrainData", stored);
        } catch (e) {
            Logger.warn(MODULE_LABEL, `Failed to remove imported terrain QM data for "${id}":`, e);
        }
    });

    Hooks.on("ionrift.overlayContentChanged", async (detail) => {
        if (detail?.moduleId !== MODULE_ID) return;
        const { ContentPackLoader } = await import("./services/packs/ContentPackLoader.js");
        await ContentPackLoader.init();
        await TerrainDataRegistry.init(true);

        const sublayer = detail.sublayer;
        const hasItems = detail.installed
            ? await OverlayItemMaterialiser.sublayerHasItems(sublayer)
            : false;

        if (detail.installed && detail.active && hasItems) {
            try {
                await OverlayItemMaterialiser.materialiseSublayer(sublayer);
            } catch (err) {
                Logger.error(MODULE_LABEL, "OverlayItemMaterialiser sublayer rebuild failed:", err);
            }
        } else if (detail.installed && hasItems && detail.overlayId) {
            try {
                await OverlayItemMaterialiser.setOverlayActive(detail.overlayId, false);
            } catch (err) {
                Logger.error(MODULE_LABEL, "OverlayItemMaterialiser deactivate failed:", err);
            }
        } else if (!detail.installed && detail.overlayId) {
            try {
                await OverlayItemMaterialiser.removeForOverlay(detail.overlayId);
            } catch (err) {
                Logger.error(MODULE_LABEL, "OverlayItemMaterialiser teardown failed:", err);
            }
        }

        // Art may have changed (art-only overlay toggled, or any uninstall).
        // Rebuild data compendiums so imgs follow; unchanged ones hash-skip.
        if (!hasItems) {
            try {
                await OverlayItemMaterialiser.materialiseAll();
            } catch (err) {
                Logger.error(MODULE_LABEL, "OverlayItemMaterialiser art refresh failed:", err);
            }
        }
    });

    // Register partials
    try {
        await foundry.applications.handlebars.loadTemplates([
            "modules/ionrift-quartermaster/templates/partials/slot-cell.hbs",
            "modules/ionrift-quartermaster/templates/partials/cache-qty-stepper.hbs",
            "modules/ionrift-quartermaster/templates/partials/cache-chat-card.hbs",
            "modules/ionrift-quartermaster/templates/compendium-forge-pick.hbs",
            "modules/ionrift-quartermaster/templates/compendium-forge-compile.hbs",
            "modules/ionrift-quartermaster/templates/compendium-forge-done.hbs"
        ]);
    } catch (e) {
        Logger.error(MODULE_LABEL, "Template load failed:", e);
    }
});

Hooks.on('ready', () => {
    IdentificationGuard.init();
    Pf2eIdentifyCooldownService.init();

    // Flush caches so every reload re-fetches fresh data
    CacheGenerator._tables = null;
    ItemPoolResolver._cache.clear();
    ItemPoolResolver._cacheExpiry = null;
    ItemPoolResolver._cursedBlocklist = null;  // rebuilds after SrdCurseAdapter compiles

    // Expose ergonomic API on game.ionrift.workshop
    game.ionrift = game.ionrift ?? {};
    game.ionrift.workshop = game.ionrift.workshop ?? {};
    game.ionrift.workshop.generateCache = (opts) => CacheGenerator.generate(opts);
    game.ionrift.workshop.createCacheItems = (result) => CacheGenerator.createCacheItems(result);
    game.ionrift.workshop.getOwnerThemes = () => CacheGenerator.getOwnerThemes();
    game.ionrift.workshop.getThemes = () => CacheGenerator.getThemes();

    game.ionrift.workshop.identification = IdentificationService;
    game.ionrift.workshop.identify = (item, opts) => IdentificationService.identify(item, opts);
    game.ionrift.workshop.appraiseItem = (item, opts) =>
        game.ionrift.quartermaster?.appraisal?.identifyWithAppraisalFee?.(item, opts);
    game.ionrift.workshop.getLatentSummary = (item) => IdentificationService.getLatentSummary(item);
    game.ionrift.workshop.priceMasker = PriceMasker;
    game.ionrift.workshop.renderItemPrice = (item) => PriceMasker.render(item);
    game.ionrift.workshop.openForgedScrolls = () => ScrollForge.openForgedPack();
    game.ionrift.workshop.convertContainer = (target, opts) => CacheConverterService.convertContainer(target, opts);
    game.ionrift.workshop.mystifyCorpse = (target, opts) => CacheConverterService.mystifyCorpse(target, opts);
    game.ionrift.workshop.bulkIdentify = (target, opts) => CacheConverterService.bulkIdentify(target, opts);

    PriceInjector.init();
    GmMystificationHintInjector.init();

    // Expose services on namespace for companion modules (Cursewright)
    game.ionrift.quartermaster.openSetupGuide = () => {};
    game.ionrift.quartermaster.itemMaskingHelper = ItemMaskingHelper;
    game.ionrift.quartermaster.identificationService = IdentificationService;
    game.ionrift.quartermaster.identificationGuard = IdentificationGuard;
    game.ionrift.quartermaster.pf2eIdentifyCooldowns = Pf2eIdentifyCooldownService;
    game.ionrift.quartermaster.standalonePoolRegistry = StandalonePoolRegistry;
    game.ionrift.quartermaster.converter = CacheConverterService;

    Logger.info(MODULE_LABEL, "Ready.");

    // Signal companion modules that QM is fully initialized.
    // Cursewright listens on this hook and sets game.ionrift.cursewright synchronously
    // within its handler, so by the time our queueMicrotask below runs, CW is wired.
    Hooks.callAll("ionrift-quartermaster.ready", game.ionrift.quartermaster);
    Logger.log(MODULE_LABEL, "Cache Generator available: game.ionrift.workshop.generateCache()");

    // ── SRD pool purge when Cursewright is present ───────────────────────────
    // Deferred one microtask so all ionrift-quartermaster.ready listeners
    // (including CW's own wiring) have completed before we inspect the namespace.
    if (game.user.isGM) {
        queueMicrotask(async () => {
            try {
                if (!game.ionrift?.cursewright) return; // CW not loaded - nothing to do
                const { getActiveCursedRegistry } = await import("./services/loot/StandalonePoolRegistry.js");
                const reg  = getActiveCursedRegistry();
                const pool = await reg.getCursedPool();
                const next = pool.filter(e => !(e.uuid || "").includes("ionrift-srd-cursed"));
                const removed = pool.length - next.length;
                if (removed > 0) {
                    await reg.setCursedPool(next);
                    Logger.info(MODULE_LABEL,
                        `Cursewright detected: purged ${removed} SRD cursed item${removed !== 1 ? "s" : ""} from pool (superseded by Cursewright).`
                    );
                    const msg = removed === 1
                        ? game.i18n.format("ionrift-quartermaster.notification.srdPurgedOne", { count: removed })
                        : game.i18n.format("ionrift-quartermaster.notification.srdPurgedOther", { count: removed });
                    ui.notifications.info(msg);
                }
            } catch (err) {
                Logger.error(MODULE_LABEL, "SRD pool purge failed:", err);
            }
        });
    }

    if (game.user.isGM && game.settings.get(MODULE_ID, "scrollForgeEnabled")
            && game.ionrift.quartermaster.adapter.supports(QM_FEATURES.SCROLL_FORGE)) {
        ScrollForge.runAfterReady().catch(err => {
            Logger.error(MODULE_LABEL, "Scroll Forge failed:", err);
        });
    }

    if (game.user.isGM) {
        queueMicrotask(async () => {
            await migrateDefaultLootPoolSources();
        });
    }

    if (game.user.isGM && game.ionrift.quartermaster.adapter.supports(QM_FEATURES.SRD_CURSES)) {
        // Only compile SRD cursed items if the source is still enabled.
        // GMs who remove it from cursedItemSources shouldn't see compile
        // errors for data they've opted out of.
        let srdSourceEnabled = true;
        try {
            const sources = JSON.parse(game.settings.get(MODULE_ID, "cursedItemSources") ?? "[]");
            srdSourceEnabled = sources.includes(SrdCurseAdapter.worldCollectionId);
        } catch { /* default to enabled on parse failure */ }

        if (srdSourceEnabled) {
            getCurseAdapter().compile().catch(err => {
                Logger.error(MODULE_LABEL, "Curse adapter compile failed:", err);
            });
        }
    }

    // Content Pack discovery + auto-compile
    if (game.user.isGM) {
        // Initialise terrain data: the module ships data only for the kernel
        // base, and the registry merges in any active overlay's data/terrains
        // folders so packs are plug-and-play with no module patch required.
        TerrainDataRegistry.init().then(() => {
            Logger.log(MODULE_LABEL,
                `TerrainDataRegistry loaded ${TerrainDataRegistry.getAll().length} terrain data folders.`);
        }).catch(err => {
            Logger.error(MODULE_LABEL, "TerrainDataRegistry init failed:", err);
        });

        ContentPackLoader.init().then(() => {
            if (ContentPackLoader.loaded && ContentPackLoader.getLoadedPacks().length > 0) {
                ContentPackCompiler.compileAll().catch(err => {
                    Logger.error(MODULE_LABEL, "Content Pack compilation failed:", err);
                });
            }
        }).catch(err => {
            Logger.error(MODULE_LABEL, "Content Pack loader failed:", err);
        });

        OverlayItemMaterialiser.materialiseAll()
            .catch(err => {
                Logger.error(MODULE_LABEL, "OverlayItemMaterialiser boot run failed:", err);
            })
            .finally(() => {
                runLootPoolCompilerBoot();
            });

        CacheConverterService.backfillLegacyZeroMaskedPrices().catch(err => {
            Logger.warn(MODULE_LABEL, "Legacy PF2e masked price backfill failed:", err);
        });
    }
});

Hooks.on("preUpdateItem", (item, changes, options) => {
    if (!game.user.isGM) return;

    // PF2e/SF2e: when the GM mystifies an item via the native sheet toggle,
    // route through Quartermaster's mask pipeline so the item gets a mundane
    // base name, description, icon, and stashed price/rarity/runes/traits.
    const pf2eStatus = foundry.utils.getProperty(changes, "system.identification.status");
    if (pf2eStatus === "unidentified" && !options?.curseBypass) {
        const adapter = game.ionrift?.quartermaster?.adapter;
        if (adapter?.detectMagicalForCache && adapter?.buildMaskUpdate) {
            const existingLatent = item.getFlag?.(MODULE_ID, "latentMagic");
            const snapshot = CacheConverterService._buildUnmaskedItemSnapshot(item, existingLatent);
            const mask = adapter.detectMagicalForCache(snapshot);
            if (mask?.isMagical) {
                const wrapped = CacheConverterService._wrapItemForRemask(item, snapshot);
                const maskUpdate = adapter.buildMaskUpdate(wrapped, mask);
                if (maskUpdate) {
                    for (const [k, v] of Object.entries(maskUpdate)) {
                        if (k === "_id") continue;
                        foundry.utils.setProperty(changes, k, v);
                    }
                    options.curseBypass = true;
                }
            }
        }
        return;
    }

    if (changes?.system?.identified !== false) return;
    // Skip items on Item Piles containers - transfer operations can trigger
    // identified changes as a side-effect; never re-identify pile items.
    if (item.parent?.flags?.["item-piles"]?.data?.enabled) return;

    const latent = item.getFlag?.(MODULE_ID, "latentMagic");
    if (!latent?.promoted) return;

    if (latent.originalName) changes.name = latent.originalName;
    if (latent.originalRarity) changes.system.rarity = latent.originalRarity;
    if (latent.originalPrice) changes.system.price = latent.originalPrice;
    if (latent.originalDescription !== undefined) {
        changes.system ??= {};
        changes.system.description ??= {};
        changes.system.description.value = latent.originalDescription;
    }
    if (latent.magicalBonus !== undefined) {
        changes.system ??= {};
        changes.system.magicalBonus = "";
    }
    if (latent.attunement) {
        changes.system ??= {};
        changes.system.attunement = "";
    }
    if (latent.originalImg) changes.img = latent.originalImg;

    options.curseBypass = true;
    options._reobscureItem = item.id;
});

Hooks.on("updateItem", (item, changes, options) => {
    if (!options._reobscureItem || options._reobscureItem !== item.id) return;
    if (!game.user.isGM) return;
    item.setFlag(MODULE_ID, "latentMagic", {
        ...item.getFlag(MODULE_ID, "latentMagic"),
        promoted: false
    });
});

// Bind cache chat card buttons
Hooks.on("renderChatMessage", (message, html) => {
    CacheGenerator.bindChatListeners(html);
});

// Sidebar buttons (GM): Loot Cache and registry (Items directory)
Hooks.on("renderItemDirectory", (app, html, _data) => {
    if (!game.user.isGM) return;

    const root = html instanceof HTMLElement ? html : (html?.[0] ?? html);
    if (!root) return;

    const adapter = game.ionrift?.quartermaster?.adapter ?? getQuartermasterAdapter();

    if (game.ionrift?.hud?.injectDirectoryButton) {
        game.ionrift.hud.injectDirectoryButton("items", root, {
            id: "loot-cache",
            className: "ionrift-cache-btn",
            label: game.i18n.localize("ionrift-quartermaster.sidebar.lootCache"),
            icon: "fas fa-treasure-chest",
            onClick: () => new CacheGeneratorApp().render(true),
            restricted: true,
            order: 10
        });

        if (adapter?.supports(QM_FEATURES.SIGNATURE_LEDGER)) {
            game.ionrift.hud.injectDirectoryButton("items", root, {
                id: "signature-ledger",
                className: "ionrift-ledger-btn",
                label: game.i18n.localize("ionrift-quartermaster.sidebar.quartermaster"),
                icon: "fas fa-book-sparkles",
                onClick: async () => {
                    const { SignatureLedgerApp } = await import("./apps/ledger/SignatureLedgerApp.js");
                    new SignatureLedgerApp().render(true);
                },
                restricted: true,
                order: 20
            });
        }
        return;
    }

    const header = root.querySelector(".directory-header") || root;
    const actions = header.querySelector(".header-actions, .action-buttons");
    let toolbar = header.querySelector(".ionrift-directory-toolbar");
    if (!toolbar) {
        toolbar = document.createElement("div");
        toolbar.className = "ionrift-directory-toolbar ionrift-item-directory-toolbar";
        if (actions && actions.parentNode) actions.after(toolbar);
        else header.prepend(toolbar);
    }

    if (!toolbar.querySelector(".ionrift-cache-btn")) {
        const cacheBtn = document.createElement("button");
        cacheBtn.type = "button";
        cacheBtn.className = "ionrift-directory-btn ionrift-cache-btn";
        cacheBtn.dataset.order = "10";
        cacheBtn.innerHTML = `<i class="fas fa-treasure-chest" aria-hidden="true"></i> ${game.i18n.localize("ionrift-quartermaster.sidebar.lootCache")}`;
        cacheBtn.addEventListener("click", (ev) => {
            ev.preventDefault();
            new CacheGeneratorApp().render(true);
        });
        toolbar.appendChild(cacheBtn);
    }

    if (adapter?.supports(QM_FEATURES.SIGNATURE_LEDGER) && !toolbar.querySelector(".ionrift-ledger-btn")) {
        const ledgerBtn = document.createElement("button");
        ledgerBtn.type = "button";
        ledgerBtn.className = "ionrift-directory-btn ionrift-ledger-btn";
        ledgerBtn.dataset.order = "20";
        ledgerBtn.innerHTML = `<i class="fas fa-book-sparkles" aria-hidden="true"></i> ${game.i18n.localize("ionrift-quartermaster.sidebar.quartermaster")}`;
        ledgerBtn.addEventListener("click", async (ev) => {
            ev.preventDefault();
            const { SignatureLedgerApp } = await import("./apps/ledger/SignatureLedgerApp.js");
            new SignatureLedgerApp().render(true);
        });
        toolbar.appendChild(ledgerBtn);
    }
});

// Automatic corpse mystification on creature death
Hooks.on("updateActor", (actor, changes, options, userId) => {
    CacheConverterService.handleActorDeathUpdate(actor, changes, options, userId);
});

Hooks.on("createToken", (tokenDoc, options, userId) => {
    CacheConverterService.handleContainerTokenCreated(tokenDoc, options, userId);
});

Hooks.on("updateCombatant", (combatant, changes, options, userId) => {
    CacheConverterService.handleCombatantUpdate(combatant, changes, options, userId);
});

Hooks.on("createActiveEffect", (effect, options, userId) => {
    CacheConverterService.handleDeathStatusOrCondition(effect, options, userId);
});

Hooks.on("deleteActiveEffect", (effect, options, userId) => {
    CacheConverterService.handleDeathStatusRemoved(effect, options, userId);
});

Hooks.on("deleteItem", (item, options, userId) => {
    CacheConverterService.handleDeathStatusRemoved(item, options, userId);
});

// Windfall Logger for Signature Items + PF2e dead condition & container mystification
Hooks.on("createItem", async (item, options, userId) => {
    CacheConverterService.handleDeathStatusOrCondition(item, options, userId);
    CacheConverterService.handleContainerItemCreated(item, options, userId);

    if (game.user.id !== userId) return; // Only process on the creating client
    if (!item.parent || item.parent.documentName !== "Actor") return;
    const adapter = game.ionrift?.quartermaster?.adapter ?? getQuartermasterAdapter();
    if (!adapter?.supports(QM_FEATURES.SIGNATURE_LEDGER)) return;
    
    // Only care if it's going into a player-owned character
    const actor = item.parent;
    if (actor.type !== "character" || !actor.hasPlayerOwner) return;

    // Check if it's an Ionrift signature stub
    const flags = item.flags?.[MODULE_ID] || {};
    if (flags.isSignature) {
        // Did we suggest someone for this? Check if it matched. 
        // Either way, log it to the actor who ACTUALLY received it.
        const rarity = item.system?.rarity || "uncommon";
        
        await SignatureLedger.logWindfall(actor.id, rarity);
        
        ui.notifications.info(game.i18n.format("ionrift-quartermaster.notification.signatureWindfall", { name: actor.name }));
    }
});

function resolveDirectoryDocId(target) {
    if (!target) return null;
    if (typeof target.data === "function") {
        const jqId = target.data("documentId") ?? target.data("entryId");
        if (jqId) return jqId;
    }
    const el = target instanceof HTMLElement ? target : (target[0] ?? null);
    const carrier = el?.closest?.("[data-entry-id], [data-document-id]") ?? el;
    return carrier?.dataset?.entryId ?? carrier?.dataset?.documentId ?? null;
}

function hasContextOption(options, label) {
    return options.some(o => (o.label ?? o.name) === label);
}

// Context menu entries (v11-v12 V1 EntryContext)
Hooks.on("getItemDirectoryEntryContext", (html, options) => {
    const adapter = game.ionrift?.quartermaster?.adapter ?? getQuartermasterAdapter();
    if (!adapter?.supports(QM_FEATURES.WORKSHOP)) return;

    const label = game.i18n.localize("ionrift-quartermaster.contextMenu.editInQuartermaster");
    if (hasContextOption(options, label)) return;
    options.push({
        name: label,
        icon: '<i class="fas fa-hammer"></i>',
        callback: li => {
            const item = game.items.get(resolveDirectoryDocId(li));
            if (item) {
                new WorkshopApp(item).render(true);
            }
        },
        condition: li => {
            if (!game.user.isGM) return false;
            const item = game.items.get(resolveDirectoryDocId(li));
            return item && item.isOwner;
        }
    });
});

// Context menu entries (v13+/v14 ApplicationV2 ContextOptions)
function addItemContextOptions(_app, options) {
    const adapter = game.ionrift?.quartermaster?.adapter ?? getQuartermasterAdapter();
    if (!adapter?.supports(QM_FEATURES.WORKSHOP)) return;

    const label = game.i18n.localize("ionrift-quartermaster.contextMenu.editInQuartermaster");
    if (hasContextOption(options, label)) return;
    options.push({
        label,
        icon: "fa-solid fa-hammer",
        onClick: (_event, target) => {
            const item = game.items.get(resolveDirectoryDocId(target));
            if (item) {
                new WorkshopApp(item).render(true);
            }
        },
        visible: target => {
            if (!game.user.isGM) return false;
            const item = game.items.get(resolveDirectoryDocId(target));
            return Boolean(item && item.isOwner);
        }
    });
}
Hooks.on("getItemDirectoryContextOptions", addItemContextOptions);
Hooks.on("getItemContextOptions", addItemContextOptions);

// Actor Directory context menu for container conversion / mystification (v11-v12 V1 EntryContext)
Hooks.on("getActorDirectoryEntryContext", (html, options) => {
    const adapter = game.ionrift?.quartermaster?.adapter ?? getQuartermasterAdapter();
    const supportsMasking = !!adapter?.supports(QM_FEATURES.LATENT_MASKING);
    const convertLabel = supportsMasking
        ? game.i18n.localize("ionrift-quartermaster.contextMenu.mystifyCache")
        : game.i18n.localize("ionrift-quartermaster.contextMenu.convertToCache");
    if (!hasContextOption(options, convertLabel)) {
        options.push({
            name: convertLabel,
            icon: supportsMasking ? '<i class="fas fa-mask"></i>' : '<i class="fas fa-box-open"></i>',
            callback: async li => {
                const actor = game.actors.get(resolveDirectoryDocId(li));
                if (actor) {
                    await CacheConverterService.convertContainer(actor);
                }
            },
            condition: li => {
                if (!game.user.isGM) return false;
                const actor = game.actors.get(resolveDirectoryDocId(li));
                return actor && CacheConverterService.isConvertibleContainer(actor);
            }
        });
    }

    if (supportsMasking) {
        const identifyAllLabel = game.i18n.localize("ionrift-quartermaster.contextMenu.identifyAllItems");
        if (!hasContextOption(options, identifyAllLabel)) {
            options.push({
                name: identifyAllLabel,
                icon: '<i class="fas fa-wand-magic-sparkles"></i>',
                callback: async li => {
                    const actor = game.actors.get(resolveDirectoryDocId(li));
                    if (actor) {
                        await CacheConverterService.bulkIdentify(actor);
                    }
                },
                condition: li => {
                    if (!game.user.isGM) return false;
                    const actor = game.actors.get(resolveDirectoryDocId(li));
                    return actor && CacheConverterService.hasMystifiedItems(actor);
                }
            });
        }
    }
});

// Actor Directory context menu for container conversion / mystification (v13+/v14 ApplicationV2 ContextOptions)
function addActorContextOptions(_app, options) {
    const adapter = game.ionrift?.quartermaster?.adapter ?? getQuartermasterAdapter();
    const supportsMasking = !!adapter?.supports(QM_FEATURES.LATENT_MASKING);
    const convertLabel = supportsMasking
        ? game.i18n.localize("ionrift-quartermaster.contextMenu.mystifyCache")
        : game.i18n.localize("ionrift-quartermaster.contextMenu.convertToCache");
    if (!hasContextOption(options, convertLabel)) {
        options.push({
            label: convertLabel,
            icon: supportsMasking ? "fa-solid fa-mask" : "fa-solid fa-box-open",
            onClick: async (_event, target) => {
                const actor = game.actors.get(resolveDirectoryDocId(target));
                if (actor) {
                    await CacheConverterService.convertContainer(actor);
                }
            },
            visible: target => {
                if (!game.user.isGM) return false;
                const actor = game.actors.get(resolveDirectoryDocId(target));
                return Boolean(actor && CacheConverterService.isConvertibleContainer(actor));
            }
        });
    }

    if (supportsMasking) {
        const identifyAllLabel = game.i18n.localize("ionrift-quartermaster.contextMenu.identifyAllItems");
        if (!hasContextOption(options, identifyAllLabel)) {
            options.push({
                label: identifyAllLabel,
                icon: "fa-solid fa-wand-magic-sparkles",
                onClick: async (_event, target) => {
                    const actor = game.actors.get(resolveDirectoryDocId(target));
                    if (actor) {
                        await CacheConverterService.bulkIdentify(actor);
                    }
                },
                visible: target => {
                    if (!game.user.isGM) return false;
                    const actor = game.actors.get(resolveDirectoryDocId(target));
                    return Boolean(actor && CacheConverterService.hasMystifiedItems(actor));
                }
            });
        }
    }
}
Hooks.on("getActorDirectoryContextOptions", addActorContextOptions);
Hooks.on("getActorContextOptions", addActorContextOptions);

// Actor Sheet header buttons for loot/container sheets and mystified corpses
Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => {
    if (!game.user.isGM) return;
    const actor = sheet.actor;
    if (!actor) return;

    const adapter = game.ionrift?.quartermaster?.adapter ?? getQuartermasterAdapter();
    const supportsMasking = !!adapter?.supports(QM_FEATURES.LATENT_MASKING);
    const isContainer = CacheConverterService.isConvertibleContainer(actor);

    if (isContainer) {
        buttons.unshift({
            label: supportsMasking ? game.i18n.localize("ionrift-quartermaster.sheetHeader.mystifyCache") : game.i18n.localize("ionrift-quartermaster.sheetHeader.convertToCache"),
            class: "ionrift-qm-mystify-header-btn",
            icon: supportsMasking ? "fas fa-mask" : "fas fa-box-open",
            onclick: async () => {
                await CacheConverterService.convertContainer(actor);
            }
        });
    }

    if (supportsMasking && CacheConverterService.hasMystifiedItems(actor)) {
        buttons.unshift({
            label: game.i18n.localize("ionrift-quartermaster.sheetHeader.identifyAll"),
            class: "ionrift-qm-identify-all-header-btn",
            icon: "fas fa-wand-magic-sparkles",
            onclick: async () => {
                await CacheConverterService.bulkIdentify(actor);
            }
        });
    }
});

// Paid NPC appraisal header button on unidentified item sheets when Ionrift Economy is active
Hooks.on("getItemSheetHeaderButtons", (sheet, buttons) => {
    if (!game.user.isGM) return;
    const appraisal = game.ionrift?.quartermaster?.appraisal;
    const item = sheet?.item ?? sheet?.document;
    if (!appraisal?.isEconomyActive?.() || !appraisal.canAppraise(item)) return;

    const fee = appraisal.computeAppraisalFee(item);
    buttons.unshift({
        label: game.i18n.format("ionrift-quartermaster.sheetHeader.chargeAppraisal", { fee: fee.formatted }),
        class: "ionrift-qm-appraise-header-btn",
        icon: "fas fa-coins",
        onclick: async () => {
            await appraisal.identifyWithAppraisalFee(item);
        }
    });
});

Hooks.on("getHeaderControlsApplicationV2", (app, controls) => {
    if (!game.user.isGM) return;
    const item = app?.item ?? app?.document;
    if (!item || item.documentName !== "Item") return;
    const appraisal = game.ionrift?.quartermaster?.appraisal;
    if (!appraisal?.isEconomyActive?.() || !appraisal.canAppraise(item)) return;

    const fee = appraisal.computeAppraisalFee(item);
    controls.push({
        icon: "fas fa-coins",
        label: game.i18n.format("ionrift-quartermaster.sheetHeader.chargeAppraisal", { fee: fee.formatted }),
        action: "ionriftChargeAppraisal",
        onClick: async () => {
            await appraisal.identifyWithAppraisalFee(item);
        }
    });
});


