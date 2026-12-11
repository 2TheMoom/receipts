// X/Twitter uses the same card as Open Graph (route settings must be declared here, not re-exported).
import OgImage from './opengraph-image';

export const runtime = 'nodejs';
export const alt = 'receipts: your 2026 onchain year, printed as a receipt';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export default OgImage;
