/** "Built by" credit: profile picture + name, linking to the builder's X profile. */
export function Credit() {
  return (
    <a className="credit" href="https://x.com/Olumi441" target="_blank" rel="noopener noreferrer" aria-label="Built by Abu Olumi, on X">
      {/* Public X avatar via unavatar.io; drop a file at public/olumi.jpg to self-host instead. */}
      <img src="https://unavatar.io/x/Olumi441" alt="" width={32} height={32} />
      <span>
        Built by <b>Abu Olumi</b>
      </span>
      <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
      </svg>
    </a>
  );
}
