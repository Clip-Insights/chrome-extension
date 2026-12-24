interface BtnTooltipProps {
  label: string;
  shortcut?: string;
}

export function BtnTooltip({ label, shortcut }: BtnTooltipProps) {
  return (
    <span className="clipinsights__btnTooltip">
      {label}
      {shortcut && <kbd className="clipinsights__btnShortcut">{shortcut}</kbd>}
    </span>
  );
}
