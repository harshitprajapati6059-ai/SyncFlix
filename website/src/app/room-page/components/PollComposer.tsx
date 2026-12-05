'use client';

/**
 * The small form a poll is written in, sitting where the reply bar sits.
 *
 * Deliberately not a modal: on a phone the keyboard is already taking half the
 * screen, and a sheet on top of that leaves nowhere to see the conversation the
 * poll is about. Two options to start with, up to four - a quick poll, not a
 * survey.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, Plus, X } from 'lucide-react';
import AppleEmojiInput from '@/components/AppleEmojiInput';
import {
  POLL_MAX_OPTIONS,
  POLL_MIN_OPTIONS,
  POLL_OPTION_MAX,
  POLL_QUESTION_MAX,
} from '@/context/chatExtras';

interface Props {
  onSubmit: (question: string, options: string[]) => void;
  onCancel: () => void;
}

const FIELD =
  'w-full bg-input border border-border rounded-lg px-2.5 py-2 text-base sm:text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring focus:ring-1 focus:ring-ring transition-colors';

export default function PollComposer({ onSubmit, onCancel }: Props) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const questionRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<(HTMLInputElement | null)[]>([]);
  /** Option to focus once it has rendered - set when one is added. */
  const focusNext = useRef<number | null>(null);

  useEffect(() => {
    questionRef.current?.focus();
  }, []);

  useEffect(() => {
    if (focusNext.current === null) return;
    optionRefs.current[focusNext.current]?.focus();
    focusNext.current = null;
  }, [options.length]);

  const filled = options.map((o) => o.trim()).filter(Boolean);
  // Two people cannot pick between "Yes" and "Yes".
  const distinct = new Set(filled.map((o) => o.toLowerCase())).size === filled.length;
  const ready = question.trim() !== '' && filled.length >= POLL_MIN_OPTIONS && distinct;

  const submit = useCallback(() => {
    if (!ready) return;
    onSubmit(question.trim(), filled);
  }, [ready, onSubmit, question, filled]);

  const addOption = useCallback(() => {
    setOptions((prev) => {
      if (prev.length >= POLL_MAX_OPTIONS) return prev;
      focusNext.current = prev.length;
      return [...prev, ''];
    });
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, index: number) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // Enter walks down the form, and sends from the last field once it can.
    const next = index + 1;
    if (next < options.length) optionRefs.current[next]?.focus();
    else if (ready) submit();
    else if (options.length < POLL_MAX_OPTIONS && options[index].trim()) addOption();
  };

  return (
    // Capped against the visible screen and scrolled inside itself: with four
    // options and a phone keyboard up, the form is taller than what is left,
    // and uncapped it pushed its own top - and the message field under it -
    // out of reach.
    <div className="mb-2 max-h-[min(24rem,calc(var(--app-height,100dvh)-14rem))] overflow-y-auto scrollbar-thin rounded-xl border border-border bg-card p-2.5 fade-in-up">
      <div className="mb-2 flex items-center gap-1.5">
        <BarChart3 size={12} className="text-primary" />
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          New poll
        </span>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Cancel poll"
          className="ml-auto tap-44 p-1 -m-1 rounded-lg text-muted-foreground hover:text-foreground transition-colors"
        >
          <X size={13} />
        </button>
      </div>

      <AppleEmojiInput
        ref={questionRef}
        type="text"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => onKeyDown(e, -1)}
        placeholder="Ask something... (What next?)"
        aria-label="Poll question"
        maxLength={POLL_QUESTION_MAX}
        enterKeyHint="next"
        className={FIELD}
      />

      <div className="mt-1.5 space-y-1.5">
        {options.map((option, index) => (
          <div key={`poll-option-${index}`} className="flex items-center gap-1.5">
            <AppleEmojiInput
              ref={(el) => {
                optionRefs.current[index] = el;
              }}
              wrapperClassName="flex-1 min-w-0"
              type="text"
              value={option}
              onChange={(e) =>
                setOptions((prev) => prev.map((o, i) => (i === index ? e.target.value : o)))
              }
              onKeyDown={(e) => onKeyDown(e, index)}
              placeholder={`Option ${index + 1}`}
              aria-label={`Option ${index + 1}`}
              maxLength={POLL_OPTION_MAX}
              enterKeyHint={index === options.length - 1 ? 'send' : 'next'}
              className={FIELD}
            />
            {options.length > POLL_MIN_OPTIONS && (
              <button
                type="button"
                onClick={() => setOptions((prev) => prev.filter((_, i) => i !== index))}
                aria-label={`Remove option ${index + 1}`}
                className="shrink-0 tap-44 p-1 rounded-lg text-muted-foreground hover:text-[var(--status-error)] transition-colors"
              >
                <X size={13} />
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="mt-2 flex items-center gap-2">
        {options.length < POLL_MAX_OPTIONS && (
          <button
            type="button"
            onClick={addOption}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <Plus size={12} /> Add option
          </button>
        )}
        {!distinct && (
          <span className="text-[10px] text-[var(--status-warning)]">Options must differ</span>
        )}
        <button
          type="button"
          onClick={submit}
          disabled={!ready}
          className="ml-auto rounded-lg bg-primary px-3 py-1.5 text-[11px] font-semibold text-primary-foreground transition-all duration-150 active:scale-95 disabled:opacity-40"
        >
          Send poll
        </button>
      </div>
    </div>
  );
}
