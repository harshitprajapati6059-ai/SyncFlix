import * as React from 'react';

export interface DitherVeilProps {
  /** Image to veil. Must be same-origin or served with CORS headers. */
  src?: string;
  fit?: 'contain' | 'cover';
  pattern?: 'bayer' | 'noise' | 'atkinson' | 'floyd' | 'lines';
  palette?: 'duotone' | 'rgb';
  pixelSize?: number;
  levels?: number;
  inkColor?: string;
  paperColor?: string;
  contrast?: number;
  brightness?: number;
  revealRadius?: number;
  softness?: number;
  linger?: number;
  rimColor?: string;
  rim?: number;
  reverse?: boolean;
  wander?: boolean;
  clickBurst?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

declare const DitherVeil: React.FC<DitherVeilProps>;
export default DitherVeil;
