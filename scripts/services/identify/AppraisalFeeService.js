import { getQuartermasterAdapter } from "../../adapters/getAdapter.js";
import { IdentificationService } from "./IdentificationService.js";

function resolveBaseAppraisalGp(systemId, effectiveLevel) {
    const lvl = Math.max(0, Number(effectiveLevel) || 0);
    if (systemId === "pf2e" || systemId === "sf2e") {
        if (lvl <= 2) return 2;
        if (lvl <= 4) return 4;
        if (lvl <= 7) return 10;
        if (lvl <= 10) return 25;
        if (lvl <= 14) return 60;
        return 150;
    }
    if (lvl <= 4) return 10;
    if (lvl <= 10) return 25;
    if (lvl <= 16) return 75;
    return 200;
}

export class AppraisalFeeService {

    static isEconomyActive() {
        return Boolean(globalThis.game?.modules?.get?.("ionrift-economy")?.active);
    }

    static canAppraise(item) {
        if (!item) return false;
        if (IdentificationService.hasPendingIdentification(item)) return true;
        const sysId = globalThis.game?.system?.id;
        if ((sysId === "pf2e" || sysId === "sf2e") && item.system?.identification?.status === "unidentified") {
            return true;
        }
        return false;
    }

    static computeAppraisalFee(item) {
        const adapter = getQuartermasterAdapter();
        const level = adapter?.getEffectiveItemLevel?.(item) ?? 0;
        const baseGp = resolveBaseAppraisalGp(adapter?.id ?? globalThis.game?.system?.id, level);

        const econApi = this.isEconomyActive()
            ? (globalThis.game?.ionrift?.economy ?? globalThis.game?.modules?.get?.("ionrift-economy")?.api)
            : null;
        if (typeof econApi?.getServiceCost === "function") {
            const cost = econApi.getServiceCost(baseGp, { category: "appraisal" });
            return {
                level,
                baseGp,
                gp: cost.gp,
                coins: cost.coins,
                formatted: cost.formatted,
                multiplier: cost.multiplier
            };
        }

        return {
            level,
            baseGp,
            gp: baseGp,
            coins: { gp: baseGp },
            formatted: `${baseGp} gp`,
            multiplier: 1.0
        };
    }

    /**
     * Charge an NPC scholar appraisal fee via Ionrift Economy and identify the item once paid.
     * Strictly GM-only. Does not reveal the item if the payer lacks sufficient coin.
     */
    static async identifyWithAppraisalFee(item, {
        payerActor = null,
        targetMode = "selected",
        postChat = true
    } = {}) {
        if (!globalThis.game?.user?.isGM) {
            return { ok: false, identified: false, reason: "not-gm" };
        }
        if (!item || !this.canAppraise(item)) {
            return { ok: false, identified: false, reason: "already-identified" };
        }

        const fee = this.computeAppraisalFee(item);
        const econApi = this.isEconomyActive()
            ? (globalThis.game?.ionrift?.economy ?? globalThis.game?.modules?.get?.("ionrift-economy")?.api)
            : null;

        let chargeResult = null;
        if (typeof econApi?.chargeService === "function") {
            const parentActor = item.parent?.documentName === "Actor" && item.parent.type === "character"
                ? item.parent
                : null;
            const resolvedActors = payerActor
                ? [payerActor]
                : (parentActor ? [parentActor] : null);
            const itemName = item.name || "Item";
            const label = globalThis.game?.i18n?.format
                ? globalThis.game.i18n.format("ionrift-quartermaster.identify.appraisalChargeLabel", { name: itemName })
                : `Appraisal: ${itemName}`;

            chargeResult = await econApi.chargeService({
                category: "appraisal",
                baseGp: fee.baseGp,
                label,
                targetMode,
                actors: resolvedActors,
                deduct: true,
                postChat
            });

            if (!chargeResult?.ok) {
                return {
                    ok: false,
                    identified: false,
                    reason: chargeResult?.reason || "insufficient-funds",
                    fee,
                    chargeResult
                };
            }
        }

        const idResult = await IdentificationService.identify(item);
        return {
            ok: Boolean(idResult?.identified),
            identified: Boolean(idResult?.identified),
            kind: idResult?.kind ?? "none",
            fee,
            chargeResult
        };
    }
}
