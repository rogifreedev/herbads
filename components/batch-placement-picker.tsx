"use client";

import { useTranslations } from "next-intl";
import {
  batchPositions, manualDefaults, placementIssue, type BatchPlacements, type BatchPosition
} from "@/lib/batch-placements";

export function BatchPlacementPicker({ value, onChange }: {
  value: BatchPlacements;
  onChange: (selection: BatchPlacements) => void;
}) {
  const t = useTranslations("batchLaunch");
  const issue = placementIssue(value);
  return (
    <fieldset id="launch-placements" tabIndex={-1} className="min-w-0 space-y-3 rounded-lg border p-4">
      <legend className="px-1 text-sm font-medium">{t("placements.title")}</legend>
      <div className="flex flex-wrap gap-x-6 gap-y-3">
        {(["advantage", "reference", "manual"] as const).map((mode) => (
          <label key={mode} className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="radio" name="placement-mode" value={mode} checked={value.mode === mode}
              className="h-4 w-4 accent-primary"
              onChange={() => onChange(mode === "manual" ? { mode, positions: manualDefaults } : { mode })}
            />
            {t(`placements.${mode}`)}
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t(`placements.${value.mode}Hint`)}</p>
      {value.mode === "manual" ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Object.entries(batchPositions).map(([platform, positions]) => (
            <fieldset key={platform} className="min-w-0 space-y-2">
              <legend className="text-sm font-medium">{t(`placements.${platform}`)}</legend>
              {positions.map((position) => {
                const id = `${platform}.${position}` as BatchPosition;
                return (
                  <label key={id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox" value={id} className="h-4 w-4 shrink-0 accent-primary"
                      checked={value.positions.includes(id)}
                      onChange={(event) => onChange({
                        mode: "manual",
                        positions: event.target.checked
                          ? [...value.positions, id]
                          : value.positions.filter((item) => item !== id)
                      })}
                    />
                    {t(`placements.${position}`)}
                  </label>
                );
              })}
            </fieldset>
          ))}
        </div>
      ) : null}
      {issue ? <p role="alert" className="text-sm text-destructive">{t(`blockers.${issue}`)}</p> : null}
    </fieldset>
  );
}
