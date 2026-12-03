"use client";

import type { ArenaEffectSettings } from "./arenaEffects";
import {
  DEFAULT_EFFECTS,
  HAPTIC,
  effectsForLevel,
  hapticSupported,
  playCue,
  previewArenaEffects,
  pulseHaptic,
  reducedMotion,
  unlockArenaEffects,
} from "./arenaEffects";

const LEVELS = [
  ["off", "끄기"],
  ["minimal", "최소"],
  ["normal", "보통"],
  ["rich", "풍부"],
] as const;

export function ArenaPreferencesView({
  effects,
  onSaveEffects,
}: {
  effects: ArenaEffectSettings;
  onSaveEffects: (next: ArenaEffectSettings) => void;
}) {
  return (
    <section className="arena-preferences arena-material" data-testid="scalp-effect-settings">
      <h2>환경 설정</h2>
      <p className="arena-note">효과는 이 브라우저에 저장됩니다. 매매 횟수에 보상을 주지 않습니다.</p>
      <div className="arena-level-row" role="radiogroup" aria-label="효과 강도">
        {LEVELS.map(([level, label]) => (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={effects.level === level}
            className={effects.level === level ? "is-active" : ""}
            onClick={() => onSaveEffects(effectsForLevel(level, effects.volume))}
          >
            {label}
          </button>
        ))}
      </div>
      {([
        ["sound", "효과음"],
        ["haptic", "진동"],
        ["motion", "움직임"],
        ["screen", "화면 반응"],
        ["chart", "차트 반응"],
        ["numbers", "손익 숫자"],
        ["opportunity", "조건 알림"],
        ["result", "결과 표시"],
        ["particles", "입자"],
      ] as const).map(([key, label]) => (
        <label key={key}>
          <input type="checkbox" checked={effects[key]} onChange={(event) => onSaveEffects({ ...effects, [key]: event.target.checked })} />
          {label}
        </label>
      ))}
      <label>효과음 음량
        <input aria-label="효과음 음량" type="range" min="0" max="1" step="0.05" value={effects.volume} onChange={(event) => onSaveEffects({ ...effects, volume: Number(event.target.value) })} />
      </label>
      <p>{hapticSupported() ? "이 브라우저는 진동을 지원합니다." : "이 브라우저는 진동을 지원하지 않습니다."}</p>
      <p>{reducedMotion() ? "움직임 줄이기가 켜져 있어 애니메이션을 줄입니다." : "애니메이션은 효과 설정을 따릅니다."}</p>
      <div className="arena-inline">
        <button type="button" data-testid="scalp-sound-test" disabled={effects.level === "off" || !effects.sound} onClick={() => { unlockArenaEffects(); playCue(effects, "tap"); }}>효과음 테스트</button>
        <button type="button" data-testid="scalp-haptic-test" disabled={effects.level === "off" || !effects.haptic} onClick={() => { unlockArenaEffects(); pulseHaptic(effects, HAPTIC.tap, "tap"); }}>진동 테스트</button>
        <button type="button" data-testid="scalp-effect-preview" disabled={effects.level === "off"} onClick={() => previewArenaEffects(effects)}>효과 미리보기</button>
        <button type="button" onClick={() => onSaveEffects(DEFAULT_EFFECTS)}>기본값</button>
      </div>
    </section>
  );
}
