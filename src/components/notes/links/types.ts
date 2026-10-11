import type { BacklinkItem } from '../../../services/linking';

export interface BacklinksPanelProps {
  backlinks: BacklinkItem[];
  onSelectBacklink: (item: BacklinkItem) => void;
  className?: string;
}
