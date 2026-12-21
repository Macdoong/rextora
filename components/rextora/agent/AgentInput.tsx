"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { ArrowRight, Square } from "lucide-react";

interface AgentInputProps {
  onSend: (query: string) => void;
  disabled?: boolean;
  disabledReason?: string;
  onStop?: () => void;
  placeholder?: string;
  contextTopLeft?: string;
  contextTopRight?: string;
  onTypingChange?: (isTyping: boolean) => void;
  variant?: "default" | "workspace";
}

export function AgentInput({
  onSend,
  disabled = false,
  disabledReason,
  onStop,
  placeholder = "가설, 심볼, 비교 조건을 입력하세요.",
  contextTopLeft,
  contextTopRight,
  onTypingChange,
  variant = "default",
}: AgentInputProps) {
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const compositionJustEndedRef = useRef(false);
  const endTimerRef = useRef<number | null>(null);

  const handleSend = useCallback(() => {
    const trimmed = (textareaRef.current?.value ?? value).trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setValue("");
    onTypingChange?.(false);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [value, disabled, onSend, onTypingChange]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // Enter may belong to the Korean IME, not to the composer.
      if (
        composingRef.current ||
        compositionJustEndedRef.current ||
        e.nativeEvent.isComposing ||
        e.nativeEvent.keyCode === 229 ||
        e.repeat
      ) {
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend],
  );

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
    if (endTimerRef.current !== null) {
      window.clearTimeout(endTimerRef.current);
      endTimerRef.current = null;
    }
  }, []);

  const handleCompositionEnd = useCallback(() => {
    composingRef.current = false;
    compositionJustEndedRef.current = true;
    endTimerRef.current = window.setTimeout(() => {
      compositionJustEndedRef.current = false;
      endTimerRef.current = null;
    }, 50);
  }, []);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    const syncFromDom = () => {
      setValue(ta.value);
      onTypingChange?.(ta.value.trim().length > 0);
    };
    ta.addEventListener("input", syncFromDom);
    ta.addEventListener("compositionstart", handleCompositionStart);
    ta.addEventListener("compositionend", handleCompositionEnd);
    return () => {
      ta.removeEventListener("input", syncFromDom);
      ta.removeEventListener("compositionstart", handleCompositionStart);
      ta.removeEventListener("compositionend", handleCompositionEnd);
      if (endTimerRef.current !== null) window.clearTimeout(endTimerRef.current);
    };
  }, [onTypingChange, handleCompositionStart, handleCompositionEnd]);

  const handleInput = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const next = e.target.value;
      setValue(next);
      onTypingChange?.(next.trim().length > 0);
      const ta = textareaRef.current;
      if (ta) {
        ta.style.height = "auto";
        ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
      }
    },
    [onTypingChange],
  );

  const canSend = value.trim().length > 0 && !disabled;

  return (
    <div>
      {disabled && disabledReason && variant === "workspace" ? (
        <p id="agent-input-disabled-reason" className="mb-2 rounded-lg border border-[#e9b456]/30 bg-[#e9b456]/10 px-3 py-2 text-[13.5px] text-[#fde3ad]">
          {disabledReason}
        </p>
      ) : null}
      <div className={variant === "workspace" ? "rx-composer-shell" : "rounded-xl border border-white/15 bg-[#121722] p-2 transition focus-within:border-[#1cd898]/60"}>
        {variant === "workspace" && (contextTopLeft || contextTopRight) ? (
          <div className="rx-composer-context-top">
            <span>{contextTopLeft ?? "승인 전 실주문 차단"}</span>
            {contextTopRight ? <span className="tnum">{contextTopRight}</span> : null}
          </div>
        ) : null}
        <div className={variant === "workspace" ? "rx-composer-box" : "flex items-end gap-2"}>
          <textarea
            ref={textareaRef}
            value={value}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            placeholder={placeholder}
            disabled={disabled}
            rows={1}
            data-testid="agent-input-textarea"
            className={
              variant === "workspace"
                ? "rx-composer-ta"
                : "min-h-[54px] sm:min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-[15.5px] leading-snug text-[#f1f3f7] placeholder:text-[#a0a9b8] focus:outline-none disabled:opacity-50"
            }
            aria-label="에이전트에게 질문"
            aria-describedby={disabled && disabledReason ? "agent-input-disabled-reason" : undefined}
          />
          <button
            type="button"
            onClick={disabled && onStop ? onStop : handleSend}
            disabled={disabled ? !onStop : !canSend}
            aria-label={disabled ? "응답 중지" : "전송"}
            data-testid="agent-input-send"
            className={
              variant === "workspace"
                ? `rx-composer-send${disabled ? " is-stop" : ""}`
                : `flex size-11 shrink-0 items-center justify-center rounded-lg transition ${
                    disabled
                      ? "border border-white/15 bg-[#121722] text-[#ffccd2] hover:bg-[#181e2c]"
                      : "bg-[#1cd898] text-[#041d15] hover:bg-[#36e4a8] disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-300"
                  }`
            }
          >
            {disabled ? (
              <Square className="size-4 fill-current" />
            ) : (
              <ArrowRight className="size-[18px]" strokeWidth={2.2} />
            )}
          </button>
        </div>
      </div>
      {variant === "workspace" ? (
        <div className="rx-composer-foot">
          <span>외부 실행 및 주문 전 소유자 승인 필수</span>
          <span className="rx-composer-foot-hint">Enter 전송 · Shift+Enter 줄바꿈 · 한글 조합 보호 활성</span>
        </div>
      ) : disabled && disabledReason ? (
        <p id="agent-input-disabled-reason" className="rextora-helper mt-1.5 px-1">
          {disabledReason}
        </p>
      ) : null}
    </div>
  );
}
