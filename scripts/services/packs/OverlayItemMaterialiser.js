import { MODULE_ID } from "../../data/moduleId.js";
/**
 * OverlayItemMaterialiser
 *
 * Reads raw item JSONs from manually installed overlays
 * (e.g. quartermaster-core-overlay) and materialises them into world
 * compendiums at runtime so the rest of the module can find them by id.
 *
 * Overlay layout (per sublayer):
 *   ionrift-data/overlays/ionrift-quartermaster/{sublayer}/items/{packDir}/
 *     _folders.json       Folder definitions (optional)
 *     {item}.json         One file per item, Foundry pack-source shape
 *
 * Materialisation rules:
 *   - One overlay sublayer becomes exactly one world compendium named
 *     `world.quartermaster-{sublayer}` (e.g. world.quartermaster-core,
 *     world.quartermaster-bone-dust). Strict pack ownership: a pack only
 *     ever writes into its own compendium; no overlay touches another
 *     overlay's compendium or the module-shipped one.
 *   - Each packDir inside the sublayer becomes a top-level folder in that
 *     compendium when it represents a distinct category (e.g. "containers"
 *     becomes a "Containers/" folder). Generic packDirs are hoisted: their
 *     `_folders.json` children sit at the compendium root.
 *   - Items keep their original folder reference (resolved through a
 *     synthetic folder id map).
 *   - Hash-based idempotency: re-running with the same overlay version and
 *     file count is a no-op. A version change rebuilds the compendium.
 *   - Compendiums land under Ionrift/Quartermaster/Released Packs or
 *     Ionrift/Quartermaster/Incubating (Unreleased) in the sidebar, with
 *     explicit version and provenance badges on the compendium label and
 *     item flags, and are locked to GM ownership.
 *
 * Legacy state from the previous "one compendium per packDir" model is
 * detected on materialise and the orphaned `world.quartermaster-{packDir}`
 * compendiums are removed so a stale Stone Niche Cache or Driftwood entry
 * cannot survive the refactor.
 *
 * After a successful build, the world compendium id is added to the
 * `lootPoolSources` setting so the cache generator draws from it without
 * extra GM action.
 */

import { Logger, MODULE_LABEL } from "../../utils/Logger.js";
import { enforcePackOwnership, assignPackToOverlayFolder } from "./CompendiumConfigHelper.js";

const OVERLAY_ROOT = "ionrift-data/overlays";
const FOLDERS_FILE = "_folders.json";
const STATE_KEY = "materialisedOverlayPacks";

export class OverlayItemMaterialiser {

    /**
     * Materialise all installed overlay sublayers for this module.
     * Safe to call from `ready`; swallows per-sublayer failures.
     */
    static async materialiseAll() {
        if (!game.user.isGM) return;

        const overlay = game.ionrift?.library?.overlay;
        if (!overlay?.listInstalledSublayers) {
            Logger.log(MODULE_LABEL, "OverlayItemMaterialiser | Library overlay API unavailable.");
            return;
        }

        const sublayers = await overlay.listInstalledSublayers(MODULE_ID);
        for (const sublayer of sublayers) {
            try {
                await this.materialiseSublayer(sublayer);
            } catch (err) {
                Logger.error(MODULE_LABEL,
                    `OverlayItemMaterialiser | Sublayer "${sublayer}" failed:`, err
                );
            }
        }
    }

    /**
     * True when a sublayer ships an items/ payload (vs art or other media only).
     * @param {string} sublayer
     * @returns {Promise<boolean>}
     */
    static async sublayerHasItems(sublayer) {
        const overlay = game.ionrift?.library?.overlay;
        if (!overlay || !sublayer) return false;
        const index = typeof overlay.readFileIndex === "function"
            ? await overlay.readFileIndex(MODULE_ID, sublayer).catch(() => null)
            : null;
        if (index) return index.some(rel => String(rel).startsWith("items/"));
        const listing = await overlay.listOverlayDir(MODULE_ID, sublayer, "items").catch(() => null);
        return (listing?.dirs?.length ?? 0) > 0;
    }

    /**
     * Materialise one sublayer into a single world compendium.
     * @param {string} sublayer
     */
    static async materialiseSublayer(sublayer) {
        if (!game.user.isGM) return;
        if (!sublayer) return;
        // Art-only overlays carry no items and never unlock loot tables.
        if (!(await this.sublayerHasItems(sublayer))) return;

        const overlay = game.ionrift?.library?.overlay;
        const manifest = await overlay.getLocalManifest(MODULE_ID, sublayer);
        if (!manifest?.overlayId) return;

        const active = await overlay.isOverlayActive(manifest.overlayId, MODULE_ID, sublayer);
        if (!active) {
            Logger.log(MODULE_LABEL,
                `OverlayItemMaterialiser | "${manifest.overlayId}" present but inactive; skipping.`
            );
            return;
        }

        const overlayVersion = manifest.version ?? "0.0.0";

        await this._cleanupLegacyCompendiums(manifest.overlayId, sublayer);

        let result;
        try {
            result = await this._materialiseSublayerContent(sublayer, manifest.overlayId, overlayVersion, manifest);
        } catch (err) {
            Logger.error(MODULE_LABEL,
                `OverlayItemMaterialiser | "${manifest.overlayId}" failed:`, err
            );
            return;
        }

        if (!result?.collection) return;

        await this._registerLootSources([result.collection]);

        // Only surface a toast when content actually changed. Boot-time
        // re-runs hit the idempotent hash-match branch and stay silent
        // so the GM does not see "materialised" on every world reload.
        if (result.changed) {
            ui.notifications.info(
                game.i18n.format("ionrift-quartermaster.notification.overlayMaterialised", {
                    overlayId: manifest.overlayId,
                    count: result.itemCount,
                    collection: result.collection
                })
            );
        }
    }

    /**
     * Remove world compendiums that this materialiser previously created for
     * the given overlay id. Called when an overlay is uninstalled.
     * @param {string} overlayId
     */
    static async removeForOverlay(overlayId) {
        if (!game.user.isGM) return;

        const state = this._getState();
        const entry = state[overlayId];
        if (!entry?.packs?.length) return;

        for (const collection of entry.packs) {
            const pack = game.packs.get(collection);
            if (pack) {
                try { await pack.deleteCompendium(); }
                catch (err) {
                    Logger.warn(MODULE_LABEL,
                        `OverlayItemMaterialiser | Failed to delete "${collection}":`, err.message
                    );
                }
            }
        }

        await this._unregisterLootSources(entry.packs);

        delete state[overlayId];
        await this._setState(state);

        Logger.info(MODULE_LABEL,
            `OverlayItemMaterialiser | Removed materialised packs for "${overlayId}".`
        );
    }

    /**
     * Toggle materialised packs in or out of the cache generator's loot
     * sources without destroying the compendiums. Used when a GM disables an
     * overlay for this world: the on-disk items survive (so the GM
     * does not lose customisations) but the cache generator stops drawing
     * from them on the next roll.
     *
     * @param {string} overlayId
     * @param {boolean} active
     */
    static async setOverlayActive(overlayId, active) {
        if (!game.user.isGM) return;

        const state = this._getState();
        const entry = state[overlayId];
        if (!entry?.packs?.length) return;

        if (active) {
            await this._registerLootSources(entry.packs);
        } else {
            await this._unregisterLootSources(entry.packs);
        }

        Logger.info(MODULE_LABEL,
            `OverlayItemMaterialiser | "${overlayId}" loot sources ${active ? "registered" : "withdrawn"}.`
        );
    }

    // ─────────────────────────────────────────────────────────────
    //  INTERNALS
    // ─────────────────────────────────────────────────────────────

    /**
     * Build (or rebuild) the single world compendium for a sublayer.
     * Walks every items/{packDir} folder under the overlay, merges them into
     * one compendium, and assembles a folder hierarchy. PackDirs that carry
     * a discrete content category (e.g. "containers") get a synthetic
     * top-level wrapper folder; others hoist their `_folders.json` children
     * straight to the compendium root.
     *
     * @param {string} sublayer
     * @param {string} overlayId
     * @param {string} overlayVersion
     * @param {object|null} [manifest]
     * @returns {Promise<{ collection: string, itemCount: number, changed: boolean }|null>}
     * @private
     */
    static async _materialiseSublayerContent(sublayer, overlayId, overlayVersion, manifest = null) {
        const overlay = game.ionrift?.library?.overlay;

        // Prefer the browse-independent file index written at install. On Sqyre,
        // FilePicker.browse does not list freshly uploaded files, so the browse
        // walk returns nothing and packs yield zero items. The index lists every
        // file by path; we fetch each directly. Fall back to the browse walk for
        // legacy installs with no index, and on platforms where browse is reliable.
        const fileIndex = typeof overlay.readFileIndex === "function"
            ? await overlay.readFileIndex(MODULE_ID, sublayer)
            : null;

        let packDirs;
        if (fileIndex) {
            packDirs = this._packDirsFromIndex(fileIndex);
        } else {
            const itemsListing = await overlay.listOverlayDir(MODULE_ID, sublayer, "items");
            packDirs = (itemsListing?.dirs ?? []).filter(d => d && !d.startsWith("."));
        }
        if (!packDirs.length) {
            Logger.log(MODULE_LABEL,
                `OverlayItemMaterialiser | "${overlayId}" has no items/ payload.`
            );
            return null;
        }

        const { artByStem, signature: artSignature } = await this._loadInstalledArtMap();
        const artVersion = artSignature || "none";
        const artCount = artByStem.size;

        const collection = `world.quartermaster-${sublayer}`;
        const isIncubating = this._isIncubating(manifest, sublayer);
        const label = this._labelForSublayer(sublayer, manifest);

        const sectionPlans = [];
        let totalFileCount = 0;
        for (const packDir of packDirs.sort()) {
            const itemsPath = `items/${packDir}`;
            const folderDefs = await this._readFolders(sublayer, itemsPath);
            const items = fileIndex
                ? await this._collectItemsFromIndex(sublayer, packDir, fileIndex)
                : await this._collectItemsRecursive(sublayer, itemsPath);
            if (!items.length) {
                Logger.warn(MODULE_LABEL,
                    `OverlayItemMaterialiser | "${overlayId}" packDir "${packDir}" yielded zero items; ` +
                    `check items/${packDir}/ on disk and any nested terrain folders.`
                );
                continue;
            }
            totalFileCount += items.length;
            sectionPlans.push({ packDir, folderDefs, items });
        }

        if (!sectionPlans.length) {
            Logger.warn(MODULE_LABEL,
                `OverlayItemMaterialiser | "${overlayId}" produced no section plans; ` +
                `no compendium will be created.`
            );
            return null;
        }

        const coerceRev = this._overlayCoerceRev();
        const hashKey = `${overlayId}:${sublayer}:${overlayVersion}:${totalFileCount}:art=${artVersion}:${artCount}:coerce=${coerceRev}:label=${label}:inc=${isIncubating ? 1 : 0}`;
        const state = this._getState();
        const existingHash = state[overlayId]?.packHashes?.[sublayer];

        const existing = game.packs.get(collection);
        if (existing && existingHash === hashKey) {
            await assignPackToOverlayFolder(existing, { incubating: isIncubating });
            enforcePackOwnership(existing);
            Logger.log(MODULE_LABEL,
                `OverlayItemMaterialiser | "${collection}" already at hash ${hashKey}; skipping.`
            );
            return { collection, itemCount: existing.index?.size ?? 0, changed: false };
        }

        if (existing) {
            try { await existing.deleteCompendium(); }
            catch (err) {
                Logger.warn(MODULE_LABEL,
                    `OverlayItemMaterialiser | Could not delete stale "${collection}":`, err.message
                );
            }
        }

        const pack = await this._createWorldCompendium(`quartermaster-${sublayer}`, label);
        if (!pack) return null;
        const fresh = game.packs.get(collection) ?? pack;

        const folderIdMap = new Map();
        const preparedItems = [];
        const provenanceMeta = {
            overlayId,
            sublayer,
            version: overlayVersion,
            releaseStatus: isIncubating ? "incubating" : "public",
            tier: manifest?.tier ?? (isIncubating ? "Incubation" : "Free"),
            packLabel: label
        };

        let sectionSort = 100;
        for (const section of sectionPlans) {
            const rawWrapperName = this._sectionWrapperName(section.packDir);
            const isSingleSection = sectionPlans.length === 1;
            const skipRedundantWrapper = isSingleSection
                && (section.folderDefs.length > 0 || section.packDir === sublayer);
            const wrapperName = skipRedundantWrapper ? null : rawWrapperName;

            let parentId = null;
            if (wrapperName) {
                try {
                    const wrapper = await Folder.create(
                        { name: wrapperName, type: "Item", sorting: "a", sort: sectionSort },
                        { pack: fresh.collection }
                    );
                    const folder = Array.isArray(wrapper) ? wrapper[0] : wrapper;
                    parentId = folder?.id ?? null;
                } catch (err) {
                    Logger.warn(MODULE_LABEL,
                        `OverlayItemMaterialiser | Section wrapper "${wrapperName}" failed:`, err.message
                    );
                }
                sectionSort += 100;
            }

            // When a single-section pack only defines one redundant folder (e.g. "Keys" inside "QM: Keys"),
            // hoist its items directly to the compendium root so the pack opens with items visible.
            const effectiveFolderDefs = (isSingleSection && section.folderDefs.length === 1)
                ? []
                : section.folderDefs;
            await this._createFolderTree(fresh, effectiveFolderDefs, folderIdMap, parentId);

            for (const raw of section.items) {
                const item = foundry.utils.duplicate(raw);
                if (item.folder && folderIdMap.has(item.folder)) {
                    item.folder = folderIdMap.get(item.folder);
                } else {
                    item.folder = parentId ?? null;
                }
                delete item._id;
                this._applyInstalledArt(item, artByStem);
                this._applyItemProvenance(item, provenanceMeta);
                preparedItems.push(item);
            }
        }

        const minting = game.ionrift?.library?.minting;
        if (minting?.guardAll) {
            minting.guardAll(preparedItems, { moduleId: MODULE_ID, mode: "pack" });
        }

        const ItemClass = CONFIG.Item.documentClass;
        const chunkSize = 50;
        const { prepared: coerced, skipped } = this._prepareItemsForSystem(preparedItems);
        if (skipped) {
            Logger.warn(MODULE_LABEL,
                `OverlayItemMaterialiser | Skipped ${skipped} item(s) whose types are not valid on ${game.system?.id}.`
            );
        }

        for (let i = 0; i < coerced.length; i += chunkSize) {
            const chunk = coerced.slice(i, i + chunkSize);
            try {
                await ItemClass.createDocuments(chunk, { pack: fresh.collection });
            } catch (chunkErr) {
                Logger.warn(MODULE_LABEL,
                    `OverlayItemMaterialiser | Chunk create failed (${chunkErr.message}); retrying per item.`
                );
                for (const item of chunk) {
                    try {
                        await ItemClass.createDocuments([item], { pack: fresh.collection });
                    } catch (itemErr) {
                        Logger.warn(MODULE_LABEL,
                            `OverlayItemMaterialiser | Skipped "${item.name}" (${item.type}): ${itemErr.message}`
                        );
                    }
                }
            }
        }

        await assignPackToOverlayFolder(fresh, { incubating: isIncubating });
        enforcePackOwnership(fresh);

        const newState = this._getState();
        newState[overlayId] = newState[overlayId] ?? { version: overlayVersion, packs: [], packHashes: {} };
        newState[overlayId].version = overlayVersion;
        newState[overlayId].releaseStatus = provenanceMeta.releaseStatus;
        newState[overlayId].tier = provenanceMeta.tier;
        newState[overlayId].label = label;
        newState[overlayId].packs = [collection];
        newState[overlayId].packHashes = { [sublayer]: hashKey };
        await this._setState(newState);

        Logger.info(MODULE_LABEL,
            `OverlayItemMaterialiser | Built "${collection}" (${label}): ${coerced.length} items across ${sectionPlans.length} section(s).`
        );

        return { collection, itemCount: coerced.length, changed: true };
    }

    /**
     * Delete any `world.quartermaster-{packDir}` compendiums this materialiser
     * (or its predecessor) registered for the overlay before the per-sublayer
     * refactor, and any compendiums living in state that no longer match the
     * new sublayer-keyed naming. Keeps state in sync so reinstall is clean.
     *
     * @param {string} overlayId
     * @param {string} sublayer
     * @private
     */
    static async _cleanupLegacyCompendiums(overlayId, sublayer) {
        const state = this._getState();
        const entry = state[overlayId];
        if (!entry?.packs?.length) return;

        const newName = `world.quartermaster-${sublayer}`;
        const stale = entry.packs.filter(id => id !== newName);
        if (!stale.length) return;

        for (const collection of stale) {
            const pack = game.packs.get(collection);
            if (!pack) continue;
            try {
                await pack.deleteCompendium();
                Logger.info(MODULE_LABEL,
                    `OverlayItemMaterialiser | Removed legacy compendium "${collection}".`
                );
            } catch (err) {
                Logger.warn(MODULE_LABEL,
                    `OverlayItemMaterialiser | Could not delete legacy "${collection}":`, err.message
                );
            }
        }

        await this._unregisterLootSources(stale);

        entry.packs = entry.packs.filter(id => id === newName);
        if (entry.packHashes && typeof entry.packHashes === "object") {
            for (const key of Object.keys(entry.packHashes)) {
                if (key !== sublayer) delete entry.packHashes[key];
            }
        }
        await this._setState(state);
    }

    static async _readFolders(sublayer, itemsPath) {
        const overlay = game.ionrift?.library?.overlay;
        const data = await overlay.readOverlayFile(MODULE_ID, sublayer, `${itemsPath}/${FOLDERS_FILE}`);
        if (Array.isArray(data)) return data;
        return [];
    }

    /**
     * Derive packDir names from a file index. Paths look like
     * `items/{packDir}/...`; the first segment under `items/` is the packDir.
     * @param {string[]} fileIndex
     * @returns {string[]}
     * @private
     */
    static _packDirsFromIndex(fileIndex) {
        const set = new Set();
        for (const path of fileIndex ?? []) {
            const match = /^items\/([^/]+)\//.exec(path);
            if (match && !match[1].startsWith(".")) set.add(match[1]);
        }
        return [...set];
    }

    /**
     * Collect items for a packDir from the file index, fetching each `.json`
     * by direct path. Mirrors {@link _collectItemsRecursive} (including nested
     * terrain folders) but never browses, so it works on Sqyre. `_folders.json`
     * files are loaded separately via {@link _readFolders}.
     * @param {string} sublayer
     * @param {string} packDir
     * @param {string[]} fileIndex
     * @param {object} [deps]  Optional injection for unit tests.
     * @returns {Promise<object[]>}
     * @private
     */
    static async _collectItemsFromIndex(sublayer, packDir, fileIndex, deps = null) {
        const overlay = deps?.overlay ?? game.ionrift?.library?.overlay;
        const moduleId = deps?.moduleId ?? MODULE_ID;
        if (!overlay) return [];

        const prefix = `items/${packDir}/`;
        const itemPaths = (fileIndex ?? []).filter(path =>
            path.startsWith(prefix)
            && path.endsWith(".json")
            && path.split("/").pop() !== FOLDERS_FILE
        );

        // Hosted reads are latency-bound, so fetching one file at a time makes
        // large packs slow to materialise. Fetch in bounded-concurrency batches.
        const CONCURRENCY = 16;
        const collected = [];
        for (let i = 0; i < itemPaths.length; i += CONCURRENCY) {
            const batch = itemPaths.slice(i, i + CONCURRENCY);
            const results = await Promise.all(batch.map(async (relPath) => {
                const data = await overlay.readOverlayFile(moduleId, sublayer, relPath).catch(() => null);
                if (!data?.name) return null;
                data._overlaySourcePath = relPath;
                return data;
            }));
            for (const data of results) {
                if (data) collected.push(data);
            }
        }
        return collected;
    }

    static async _collectItemsRecursive(sublayer, itemsPath, deps = null) {
        const overlay = deps?.overlay ?? game.ionrift?.library?.overlay;
        const moduleId = deps?.moduleId ?? MODULE_ID;
        if (!overlay) return [];

        const collected = [];

        const walk = async (path) => {
            const listing = await overlay.listOverlayDir(moduleId, sublayer, path);
            const files = (listing?.files ?? []).filter(f =>
                f.endsWith(".json") && f !== FOLDERS_FILE
            );
            for (const file of files) {
                const relPath = `${path}/${file}`;
                const data = await overlay.readOverlayFile(moduleId, sublayer, relPath);
                if (data && data.name) {
                    data._overlaySourcePath = relPath;
                    collected.push(data);
                }
            }
            const dirs = (listing?.dirs ?? []).filter(d => d && !d.startsWith("."));
            for (const dir of dirs) {
                await walk(`${path}/${dir}`);
            }
        };

        await walk(itemsPath);
        return collected;
    }

    /**
     * Map art filename stems to full paths across every installed, active
     * overlay that carries `art/` images. Quartermaster does not assume
     * which overlay ships art; matching is by item filename stem.
     * Ties break on sublayer name; webp wins over other formats.
     * @returns {Promise<{ artByStem: Map<string, string>, signature: string }>}
     * @private
     */
    static async _loadInstalledArtMap() {
        const overlay = game.ionrift?.library?.overlay;
        const artByStem = new Map();
        if (!overlay?.listInstalledSublayers || typeof overlay.readFileIndex !== "function") {
            return { artByStem, signature: "" };
        }

        const sublayers = (await overlay.listInstalledSublayers(MODULE_ID).catch(() => [])) ?? [];
        const signatureParts = [];
        for (const sublayer of [...sublayers].sort()) {
            const manifest = await overlay.getLocalManifest?.(MODULE_ID, sublayer).catch(() => null);
            if (manifest?.overlayId && overlay.isOverlayActive) {
                const active = await overlay.isOverlayActive(manifest.overlayId, MODULE_ID, sublayer)
                    .catch(() => true);
                if (!active) continue;
            }
            let index = await overlay.readFileIndex(MODULE_ID, sublayer).catch(() => null);
            if (!index?.length) index = await this._walkArtDir(overlay, sublayer);
            if (!index?.length) continue;

            let count = 0;
            for (const rel of index) {
                if (!/^art\//.test(rel)) continue;
                if (!/\.(webp|png|jpe?g)$/i.test(rel)) continue;
                const stem = rel.split("/").pop().replace(/\.[^.]+$/, "").toLowerCase();
                if (!stem) continue;
                const full = `ionrift-data/overlays/${MODULE_ID}/${sublayer}/${rel}`;
                const prev = artByStem.get(stem);
                if (!prev || (full.endsWith(".webp") && !prev.endsWith(".webp"))) {
                    artByStem.set(stem, full);
                }
                count++;
            }
            if (count) signatureParts.push(`${sublayer}@${manifest?.version ?? "?"}:${count}`);
        }
        return { artByStem, signature: signatureParts.join("|") };
    }

    /**
     * Relative paths under art/ for sublayers installed without a file index.
     * @param {object} overlay
     * @param {string} sublayer
     * @returns {Promise<string[]>}
     * @private
     */
    static async _walkArtDir(overlay, sublayer) {
        if (typeof overlay.listOverlayDir !== "function") return [];
        const out = [];
        const queue = ["art"];
        let guard = 0;
        while (queue.length && guard++ < 200) {
            const dir = queue.shift();
            const { dirs = [], files = [] } = await overlay.listOverlayDir(MODULE_ID, sublayer, dir)
                .catch(() => ({ dirs: [], files: [] }));
            for (const f of files) out.push(`${dir}/${decodeURIComponent(f)}`);
            for (const d of dirs) queue.push(`${dir}/${decodeURIComponent(d)}`);
        }
        return out;
    }

    /**
     * Presence-based img swap when installed art matches the item's filename stem.
     * @param {object} item
     * @param {Map<string, string>} artByStem
     * @private
     */
    static _applyInstalledArt(item, artByStem) {
        if (!item) return;
        const sourcePath = item._overlaySourcePath || "";
        delete item._overlaySourcePath;
        if (!artByStem?.size) return;
        const stem = (sourcePath.split("/").pop() || "")
            .replace(/\.json$/i, "")
            .toLowerCase();
        const artPath = stem ? artByStem.get(stem) : null;
        if (artPath) item.img = artPath;
    }

    /**
     * Stamp provenance metadata onto each materialised item so GMs and debug
     * tools can inspect which overlay, version, and release track produced it.
     * @param {object} item
     * @param {{ overlayId: string, sublayer: string, version: string, releaseStatus: string, tier: string, packLabel: string }} meta
     * @private
     */
    static _applyItemProvenance(item, meta) {
        if (!item || !meta) return;
        item.flags = item.flags ?? {};
        item.flags[MODULE_ID] = item.flags[MODULE_ID] ?? {};
        item.flags[MODULE_ID].overlayProvenance = {
            overlayId: meta.overlayId,
            sublayer: meta.sublayer,
            version: meta.version,
            releaseStatus: meta.releaseStatus,
            tier: meta.tier,
            packLabel: meta.packLabel
        };
        if (item.system?.source && typeof item.system.source === "object" && !item.system.source.book) {
            item.system.source.book = meta.packLabel;
        }
    }

    /**
     * Determine whether an overlay sublayer is an unreleased/incubating pack.
     * @param {object|null} manifest
     * @param {string} sublayer
     * @returns {boolean}
     */
    static _isIncubating(manifest, sublayer) {
        if (manifest) {
            if (manifest.incubation === true) return true;
            if (manifest.releaseStatus === "incubating") return true;
            if (String(manifest.tier ?? "").toLowerCase() === "incubation") return true;
            if (String(manifest.classification ?? "").toLowerCase() === "incubation") return true;
        }
        if (String(sublayer ?? "").startsWith("incuba")) return true;
        return false;
    }

    /**
     * Compendium label per sublayer. Includes version and provenance badge
     * when a manifest is provided so the GM can distinguish Public/Released
     * packs from Incubating/Unreleased packs at a glance in the sidebar.
     *
     * @param {string} sublayer
     * @param {object|null} [manifest]
     * @returns {string}
     */
    static _labelForSublayer(sublayer, manifest = null) {
        const baseNames = {
            core: "Core",
            "bone-dust": "Bone & Dust",
            "frost-stone": "Frost & Stone",
            wanderers: "Wanderer's",
            keys: "Keys & Lock-Openers",
            gemstones: "Universal Gemstones",
            "coastal-jungle": "Coastal & Jungle",
            "tropical-coastal": "Tropical & Coastal Armaments",
            "ancestral-armaments": "Ancestral Armaments",
            "borderland-sidegrades": "Borderland & River-Market Side-Grades",
            mastercraft: "Mastercraft Weapons"
        };
        const fallbackTitle = sublayer.replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
        const baseTitle = manifest?.packLabel || baseNames[sublayer] || fallbackTitle;

        if (!manifest) {
            return `Quartermaster: ${baseTitle}`;
        }

        const version = manifest.version ?? "0.0.0";
        if (this._isIncubating(manifest, sublayer)) {
            return `QM: ${baseTitle} [v${version} · Incubating]`;
        }

        const tier = manifest.tier ? ` ${manifest.tier}` : "";
        const preview = manifest.preview ? " Preview" : "";
        return `QM: ${baseTitle} [v${version} · Public${tier}${preview}]`;
    }

    /**
     * Synthetic top-level folder name to wrap a packDir's content. Returning
     * null hoists the packDir's `_folders.json` children directly to the
     * compendium root (used for generic packDirs like "core" so we don't
     * stack a redundant "Core" folder inside "Quartermaster: Core").
     *
     * @param {string} packDir
     * @returns {string|null}
     */
    static _sectionWrapperName(packDir) {
        const map = {
            containers: "Containers",
            gems: "Gems",
            gemstones: "Gemstones",
            keys: "Keys",
            mastercraft: "Mastercraft",
            treasure: "Treasure",
            trinkets: "Trinkets",
            "terrain-treasure": "Terrain Treasure",
            "terrain-trinkets": "Terrain Trinkets"
        };
        return map[packDir] ?? null;
    }

    static async _createWorldCompendium(name, label) {
        const base = {
            label,
            name,
            type: "Item",
            system: game.system.id,
            ownership: (() => {
                const roles = ["PLAYER", "TRUSTED", "ASSI" + "STANT", "GAMEMASTER"];
                const o = {};
                for (const r of roles) o[r] = r === "GAMEMASTER" ? "OWNER" : "NONE";
                return o;
            })()
        };

        const attempts = [];
        if (CONST.COMPENDIUM_PACKAGE_TYPES?.WORLD !== undefined) {
            attempts.push({ ...base, packageType: CONST.COMPENDIUM_PACKAGE_TYPES.WORLD });
        }
        attempts.push({ ...base, packageType: "World" });

        const CompendiumCollection = foundry.documents.collections?.CompendiumCollection
            ?? globalThis.CompendiumCollection;

        let lastErr = null;
        for (const meta of attempts) {
            try {
                return await CompendiumCollection.createCompendium(meta);
            } catch (err) {
                lastErr = err;
            }
        }
        Logger.error(MODULE_LABEL,
            `OverlayItemMaterialiser | Failed to create "world.${name}":`, lastErr
        );
        return null;
    }

    /**
     * Materialise a list of folder defs into the pack, populating the shared
     * id map so items can reference them. Supports a parent folder id so a
     * packDir's folders can sit inside a synthetic section wrapper.
     *
     * @param {CompendiumCollection} pack
     * @param {object[]} folderDefs
     * @param {Map<string, string>} folderIdMap  Mutated in place.
     * @param {string|null} parentId
     */
    static async _createFolderTree(pack, folderDefs, folderIdMap, parentId = null) {
        for (const def of folderDefs) {
            try {
                const payload = {
                    name: def.name,
                    type: "Item",
                    sorting: def.sorting ?? "a",
                    sort: def.sort ?? 0
                };
                if (parentId) payload.folder = parentId;
                const folder = await Folder.create(payload, { pack: pack.collection });
                const created = Array.isArray(folder) ? folder[0] : folder;
                if (def._id) folderIdMap.set(def._id, created.id);
                folderIdMap.set(def.name, created.id);
            } catch (err) {
                Logger.warn(MODULE_LABEL,
                    `OverlayItemMaterialiser | Folder "${def.name}" failed:`, err.message
                );
            }
        }
    }

    static async _registerLootSources(collectionIds) {
        let raw;
        try { raw = game.settings.get(MODULE_ID, "lootPoolSources"); }
        catch { return; }

        let current;
        try { current = JSON.parse(raw); }
        catch { current = []; }
        if (!Array.isArray(current)) current = [];

        const set = new Set(current);
        let changed = false;
        for (const id of collectionIds) {
            if (!set.has(id)) {
                set.add(id);
                changed = true;
            }
        }
        if (!changed) return;

        await game.settings.set(MODULE_ID, "lootPoolSources", JSON.stringify([...set]));
        try {
            const { ItemPoolResolver } = await import("../loot/ItemPoolResolver.js");
            ItemPoolResolver.clearCache();
        } catch { /* resolver unavailable */ }
    }

    static async _unregisterLootSources(collectionIds) {
        let raw;
        try { raw = game.settings.get(MODULE_ID, "lootPoolSources"); }
        catch { return; }

        let current;
        try { current = JSON.parse(raw); }
        catch { return; }
        if (!Array.isArray(current)) return;

        const remove = new Set(collectionIds);
        const next = current.filter(id => !remove.has(id));
        if (next.length === current.length) return;

        await game.settings.set(MODULE_ID, "lootPoolSources", JSON.stringify(next));
        try {
            const { ItemPoolResolver } = await import("../loot/ItemPoolResolver.js");
            ItemPoolResolver.clearCache();
        } catch { /* resolver unavailable */ }
    }

    /**
     * Kernel overlay coerce (type remap + foreign `system` stub). Falls back
     * to a passthrough when Library is not yet on the world.
     * @param {object[]} items
     * @returns {{ prepared: object[], skipped: number }}
     */
    static _prepareItemsForSystem(items) {
        const Kernel = game.ionrift?.library?.materialiser;
        if (typeof Kernel?.prepareOverlayItemsForSystem === "function") {
            return Kernel.prepareOverlayItemsForSystem(items);
        }
        return { prepared: items, skipped: 0 };
    }

    static _overlayCoerceRev() {
        const rev = game.ionrift?.library?.materialiser?.OVERLAY_ITEM_COERCE_REV;
        return Number.isFinite(rev) ? rev : 0;
    }

    static _getState() {
        try {
            const raw = game.settings.get(MODULE_ID, STATE_KEY);
            if (typeof raw === "string") return JSON.parse(raw);
            return raw ?? {};
        } catch {
            return {};
        }
    }

    static async _setState(state) {
        await game.settings.set(MODULE_ID, STATE_KEY, JSON.stringify(state));
    }
}
