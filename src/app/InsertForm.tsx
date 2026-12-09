'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function InsertForm() {
  const router = useRouter();
  const [v, setV] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
      onSubmit={(e) => {
        e.preventDefault();
        const q = v.trim();
        const sol = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q);
        if (!/^0x[0-9a-fA-F]{40}$/.test(q) && !sol && !/^[^\s/]+\.[a-z]+$/i.test(q)) {
          setErr('Enter an ENS name, a Basename, a .sol name, a 0x address or a Solana address.');
          return;
        }
        router.push(`/r/${encodeURIComponent(sol ? q : q.toLowerCase())}`);
      }}
    >
      <label htmlFor="wallet" style={{ fontSize: 13, color: 'var(--printer-text)' }}>Insert an ENS, Basename, .sol name or address (EVM or Solana)</label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        <input id="wallet" type="text" autoComplete="off" spellCheck={false} placeholder="yourname.eth" value={v} onChange={(e) => { setV(e.target.value); setErr(null); }} />
        <button type="submit">PRINT</button>
      </div>
      {err && <span className="err" role="alert">{err}</span>}
    </form>
  );
}
