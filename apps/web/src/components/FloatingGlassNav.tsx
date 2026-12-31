'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRightIcon, BrandMarkSvg } from './Icons';

/**
 * Combines WeaveOS sticky top header precision + Coframe centered frosted morphing glass pill
 * that adapts width and crisp hairline elevation smoothly on scroll.
 */
export function FloatingGlassNav() {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 36);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header className={`navbar ${scrolled ? 'is-scrolled' : ''}`}>
      <div className="container nav-inner">
        <Link href="/" className="brand" aria-label="LedgerMatch Home">
          <span className="brand-mark">
            <BrandMarkSvg />
          </span>
          <span>LedgerMatch</span>
        </Link>

        <nav
          className={`cfn-glass-nav ${scrolled ? 'expanded' : ''}`}
          aria-label="Primary Navigation"
        >
          <a href="#workflow">Pipeline</a>
          <a href="#features">Architecture</a>
          <a href="#security">Governance</a>
          <a href="#pricing">Pricing</a>
          <a href="#faq">FAQ</a>
        </nav>

        <div className="nav-actions">
          <Link href="/login" className="btn btn-weave-outline">
            Sign In
          </Link>
          <Link href="/signup" className="btn btn-weave-primary">
            <span>Start Pilot</span>
            <ArrowRightIcon />
          </Link>
        </div>
      </div>
    </header>
  );
}
