import type { ReactNode } from "react";
import {
  SectionCard,
  type SectionCardDisclosureProps,
  type SectionCardHeadingProps
} from "./SectionCard";

type CompareItemsSectionProps<TItem> = SectionCardHeadingProps &
  SectionCardDisclosureProps & {
    items: TItem[];
    renderItems: (items: TItem[]) => ReactNode;
  };

/**
 * A section listing changed items. Without items, the heading's summary and
 * detail already say why (no changes, no data, loading, or the error), so no
 * empty-state box is rendered.
 */
export function CompareItemsSection<TItem>({
  items,
  renderItems,
  ...cardProps
}: CompareItemsSectionProps<TItem>): React.JSX.Element {
  return <SectionCard {...cardProps}>{items.length > 0 ? renderItems(items) : null}</SectionCard>;
}
