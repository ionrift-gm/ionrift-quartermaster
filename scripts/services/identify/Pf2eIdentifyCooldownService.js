import { MODULE_ID, MODULE_LABEL } from "../../data/moduleId.js";
import { Logger } from "../../utils/Logger.js";

const ONE_WEEK_SECONDS = 604800;
const FLAG_KEY = "identifyCooldowns";
const ROLL_OPTION_PREFIX = "ionrift-identify-item:";
const INLINE_IDENTIFY_SELECTOR = [
    '[data-pf2-action="identify-magic"]',
    '[data-pf2-action="identify-alchemy"]',
    '[data-pf2-action="recall-knowledge"]'
].join(", ");

/**
 * Tracks PF2e/SF2e failed Identify Magic lockouts (1 week in world time or next level up)
 * uniformly across all unidentified items so cooldowns never telegraph cursed gear.
 */
export class Pf2eIdentifyCooldownService {
    static ONE_WEEK_SECONDS = ONE_WEEK_SECONDS;
    static FLAG_KEY = FLAG_KEY;
    static ROLL_OPTION_PREFIX = ROLL_OPTION_PREFIX;
    static _initialized = false;
    static _captureInstalled = false;

    static isPf2eFamily() {
        const id = globalThis.game?.system?.id;
        return id === "pf2e" || id === "sf2e";
    }

    static getWorldTime() {
        return Number(globalThis.game?.time?.worldTime ?? 0) || 0;
    }

    static getActorLevel(actor) {
        return Number(actor?.level ?? actor?.system?.details?.level?.value ?? 1) || 1;
    }

    static _readCooldownMap(item) {
        const fromFlags = item?.flags?.[MODULE_ID]?.[FLAG_KEY];
        if (fromFlags && typeof fromFlags === "object") return fromFlags;
        const fromGetFlag = item?.getFlag?.(MODULE_ID, FLAG_KEY);
        return fromGetFlag && typeof fromGetFlag === "object" ? fromGetFlag : null;
    }

    static getLockoutStatus(item, actor, { nowWorldTime = this.getWorldTime() } = {}) {
        if (!item || !actor?.id) return { locked: false };
        if (item.system?.identification?.status === "identified") return { locked: false };

        const map = this._readCooldownMap(item);
        const entry = map?.[actor.id];
        if (!entry || typeof entry !== "object") return { locked: false };

        const currentLevel = this.getActorLevel(actor);
        const failedAtLevel = Number(entry.failedAtLevel ?? currentLevel);
        const failedAtWorldTime = Number(entry.failedAtWorldTime ?? 0);

        if (currentLevel > failedAtLevel || nowWorldTime >= failedAtWorldTime + ONE_WEEK_SECONDS) {
            return { locked: false };
        }

        return {
            locked: true,
            remainingSeconds: Math.max(0, (failedAtWorldTime + ONE_WEEK_SECONDS) - nowWorldTime),
            unlockAtLevel: failedAtLevel + 1,
            entry
        };
    }

    static formatRemainingDuration(seconds) {
        const totalHours = Math.max(1, Math.ceil(Number(seconds || 0) / 3600));
        const days = Math.floor(totalHours / 24);
        const hours = totalHours % 24;
        if (days > 0 && hours > 0) return `${days}d ${hours}h`;
        if (days > 0) return `${days}d`;
        return `${hours}h`;
    }

    static async recordFailedAttempt(item, actor, { nowWorldTime = this.getWorldTime() } = {}) {
        if (!globalThis.game?.user?.isGM || !item || !actor?.id) return false;
        const existing = this._readCooldownMap(item) ?? {};
        const next = {
            ...existing,
            [actor.id]: {
                actorName: actor.name ?? "",
                failedAtWorldTime: nowWorldTime,
                failedAtLevel: this.getActorLevel(actor)
            }
        };
        try {
            await item.update({ [`flags.${MODULE_ID}.${FLAG_KEY}`]: next }, { curseBypass: true });
            return true;
        } catch (err) {
            Logger.warn(MODULE_LABEL, "Failed to record identify lockout:", err);
            return false;
        }
    }

    static async clearCooldowns(item, actorId = null) {
        if (!globalThis.game?.user?.isGM || !item) return false;
        const existing = this._readCooldownMap(item) ?? {};
        let next = {};
        if (actorId) {
            next = { ...existing };
            delete next[actorId];
        }
        try {
            await item.update({ [`flags.${MODULE_ID}.${FLAG_KEY}`]: next }, { curseBypass: true });
            return true;
        } catch (err) {
            Logger.warn(MODULE_LABEL, "Failed to clear identify lockouts:", err);
            return false;
        }
    }

    static extractItemUuidFromOptions(options) {
        if (!Array.isArray(options)) return null;
        for (const opt of options) {
            if (typeof opt === "string" && opt.startsWith(ROLL_OPTION_PREFIX)) {
                const value = opt.slice(ROLL_OPTION_PREFIX.length).trim();
                if (value) return value;
            }
        }
        return null;
    }

    static appendItemRollOption(element, itemUuid) {
        if (!element?.dataset || !itemUuid) return;
        const token = `${ROLL_OPTION_PREFIX}${itemUuid}`;
        const raw = String(element.dataset.pf2Options ?? "").trim();
        const parts = raw ? raw.split(/[,\s]+/).filter(Boolean) : [];
        if (!parts.includes(token)) {
            parts.push(token);
            element.dataset.pf2Options = parts.join(",");
        }
    }

    static _resolveRollingActor() {
        const controlled = globalThis.canvas?.tokens?.controlled ?? [];
        if (controlled[0]?.actor) return controlled[0].actor;
        return globalThis.game?.user?.character ?? null;
    }

    static _onDocumentClickCapture(event) {
        if (!Pf2eIdentifyCooldownService.isPf2eFamily()) return;
        const el = event?.target?.closest?.(INLINE_IDENTIFY_SELECTOR);
        if (!el) return;

        const itemUuid = String(el.dataset?.pf2Item ?? "").trim();
        if (!itemUuid) return;

        Pf2eIdentifyCooldownService.appendItemRollOption(el, itemUuid);

        const isGmOverride = Boolean(globalThis.game?.user?.isGM && event.shiftKey);
        if (isGmOverride) return;

        const actor = Pf2eIdentifyCooldownService._resolveRollingActor();
        const item = typeof globalThis.fromUuidSync === "function" ? globalThis.fromUuidSync(itemUuid) : null;
        if (!actor || !item) return;

        const status = Pf2eIdentifyCooldownService.getLockoutStatus(item, actor);
        if (!status.locked) return;

        event.preventDefault();
        event.stopImmediatePropagation();

        const remaining = Pf2eIdentifyCooldownService.formatRemainingDuration(status.remainingSeconds);
        const msg = globalThis.game?.i18n?.format?.("ionrift-quartermaster.identify.pf2eCooldownBlocked", {
            actor: actor.name ?? "Character",
            item: item.name ?? "Item",
            remaining,
            level: status.unlockAtLevel
        }) ?? `${actor.name} cannot retry identifying ${item.name} yet (wait ${remaining} or reach Level ${status.unlockAtLevel}).`;
        globalThis.ui?.notifications?.warn?.(msg);
    }

    static async _onCreateChatMessage(message) {
        if (!globalThis.game?.user?.isGM) return;
        if (globalThis.game?.users?.activeGM && !globalThis.game.users.activeGM.isSelf) return;
        if (!Pf2eIdentifyCooldownService.isPf2eFamily()) return;

        const ctx = message?.flags?.pf2e?.context;
        if (!ctx) return;

        const itemUuid = Pf2eIdentifyCooldownService.extractItemUuidFromOptions(ctx.options);
        if (!itemUuid) return;

        const item = typeof globalThis.fromUuid === "function"
            ? await globalThis.fromUuid(itemUuid)
            : null;
        const actor = message.actor
            ?? (message.speaker?.actor ? globalThis.game.actors?.get?.(message.speaker.actor) : null);

        const outcome = ctx.outcome ?? null;
        const rollTotal = Number(message.rolls?.[0]?.total ?? NaN);
        const natD20 = Number(message.rolls?.[0]?.dice?.[0]?.total ?? NaN);
        const dc = Number(ctx.dc?.value ?? NaN);

        if ((outcome === "failure" || outcome === "criticalFailure") && item && actor) {
            await Pf2eIdentifyCooldownService.recordFailedAttempt(item, actor);
        }

        globalThis.Hooks?.callAll?.("ionrift-quartermaster.pf2eIdentifyCheckRolled", {
            message,
            item,
            actor,
            itemUuid,
            outcome,
            rollTotal: Number.isFinite(rollTotal) ? rollTotal : null,
            natD20: Number.isFinite(natD20) ? natD20 : null,
            dc: Number.isFinite(dc) ? dc : null
        });
    }

    static _onRenderIdentifyPopup(app, element) {
        if (!globalThis.game?.user?.isGM) return;
        if (!Pf2eIdentifyCooldownService.isPf2eFamily()) return;
        const isPopup = app?.constructor?.name === "IdentifyItemPopup"
            || String(app?.id ?? "").startsWith("identify-item-");
        if (!isPopup || !app?.item) return;

        const root = element instanceof HTMLElement ? element : (element?.[0] ?? app?.element ?? null);
        if (!root?.querySelector) return;
        if (root.querySelector(".ionrift-qm-pf2e-cooldowns")) return;

        const actors = [];
        for (const actor of globalThis.game?.actors ?? []) {
            if (actor?.type !== "character") continue;
            const status = Pf2eIdentifyCooldownService.getLockoutStatus(app.item, actor);
            if (!status.locked) continue;
            const remaining = Pf2eIdentifyCooldownService.formatRemainingDuration(status.remainingSeconds);
            actors.push(`${actor.name} (${remaining} / Lv ${status.unlockAtLevel})`);
        }
        if (!actors.length) return;

        const wrap = document.createElement("div");
        wrap.className = "ionrift-qm-pf2e-cooldowns";
        wrap.style.cssText = "margin:6px 0;padding:6px 8px;border:1px solid rgba(245,158,11,0.35);border-radius:4px;background:rgba(245,158,11,0.08);font-size:0.82em;display:flex;align-items:center;justify-content:space-between;gap:8px;";

        const text = document.createElement("span");
        text.textContent = globalThis.game.i18n.format("ionrift-quartermaster.identify.pf2eCooldownPopupHeading", {
            entries: actors.join(", ")
        });
        wrap.appendChild(text);

        const clearBtn = document.createElement("button");
        clearBtn.type = "button";
        clearBtn.textContent = globalThis.game.i18n.localize("ionrift-quartermaster.identify.pf2eCooldownClear");
        clearBtn.style.cssText = "flex:0 0 auto;padding:2px 8px;font-size:0.9em;cursor:pointer;";
        clearBtn.addEventListener("click", async (ev) => {
            ev.preventDefault();
            await Pf2eIdentifyCooldownService.clearCooldowns(app.item);
            globalThis.ui?.notifications?.info?.(
                globalThis.game.i18n.format("ionrift-quartermaster.identify.pf2eCooldownCleared", {
                    item: app.item.name ?? "Item"
                })
            );
            app.render?.();
        });
        wrap.appendChild(clearBtn);

        const anchor = root.querySelector("form") ?? root;
        anchor.appendChild(wrap);
    }

    static init() {
        if (this._initialized) return;
        this._initialized = true;

        if (!this._captureInstalled && typeof document !== "undefined") {
            this._captureInstalled = true;
            document.addEventListener("click", Pf2eIdentifyCooldownService._onDocumentClickCapture, true);
        }

        if (typeof Hooks !== "undefined") {
            Hooks.on("createChatMessage", (message) => {
                Pf2eIdentifyCooldownService._onCreateChatMessage(message).catch((err) => {
                    Logger.warn(MODULE_LABEL, "PF2e identify check listener failed:", err);
                });
            });
            Hooks.on("renderApplicationV2", (app, element) => {
                Pf2eIdentifyCooldownService._onRenderIdentifyPopup(app, element);
            });
        }
    }
}
