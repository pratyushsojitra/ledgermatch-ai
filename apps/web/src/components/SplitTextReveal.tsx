'use client';

import { useEffect, useRef, useState } from 'react';

interface SplitTextRevealProps {
  text: string;
  highlightWords?: string[];
  as?: 'h1' | 'h2' | 'h3' | 'p';
  className?: string;
  staggerMs?: number;
  baseDelayMs?: number;
  immediate?: boolean;
}

/**
 * Ventriloc-inspired masked word-by-word upward slide with slow Apple deceleration curve
 * cubic-bezier(0.19, 1, 0.22, 1). Triggers cleanly on scroll or immediately in Hero.
 */
export function SplitTextReveal({
  text,
  highlightWords = [],
  as: Tag = 'h2',
  className = '',
  staggerMs = 75,
  baseDelayMs = 60,
  immediate = false,
}: SplitTextRevealProps) {
  const ref = useRef<HTMLHeadingElement | null>(null);
  const [inView, setInView] = useState(immediate);

  useEffect(() => {
    if (immediate) {
      setInView(true);
      return;
    }
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.94) {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            observer.disconnect();
            break;
          }
        }
      },
      { threshold: 0.15, rootMargin: '0px 0px -30px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [immediate]);

  const words = text.split(' ');
  const highlightSet = new Set(highlightWords.map((w) => w.toLowerCase()));

  return (
    <Tag ref={ref} className={`v-split-text ${inView ? 'is-inview' : ''} ${className}`.trim()}>
      {words.map((word, idx) => {
        const clean = word.replace(/[.,!?&]/g, '').toLowerCase();
        const isHi = highlightSet.has(clean);
        return (
          <span key={`${word}-${idx}`} className="v-word-mask">
            <span
              className={`v-word-inner ${isHi ? 'v-word-accent' : ''}`}
              style={{ transitionDelay: `${baseDelayMs + idx * staggerMs}ms` }}
            >
              {word}
            </span>
            {idx < words.length - 1 ? '\u00A0' : ''}
          </span>
        );
      })}
    </Tag>
  );
}

interface TypewriterTextProps {
  text: string;
  className?: string;
  charStaggerMs?: number;
}

/**
 * Ventriloc-inspired character-by-character typewriter reveal with accent color sweep.
 */
export function TypewriterText({ text, className = '', charStaggerMs = 26 }: TypewriterTextProps) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.94) {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            observer.disconnect();
            break;
          }
        }
      },
      { threshold: 0.2 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <span ref={ref} className={`v-typewriter ${inView ? 'is-inview' : ''} ${className}`.trim()} aria-label={text}>
      {Array.from(text).map((ch, idx) => (
        <span
          key={idx}
          aria-hidden="true"
          className="v-tw-char"
          style={{ transitionDelay: `${idx * charStaggerMs}ms` }}
        >
          {ch === ' ' ? '\u00A0' : ch}
        </span>
      ))}
    </span>
  );
}
