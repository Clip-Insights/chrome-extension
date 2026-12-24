import type { ReactNode } from 'react';
import { CloseIcon } from '@/ui/icons';

interface ViewHeaderActionProps {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}

export function ViewHeaderAction({ label, onClick, disabled, danger, children }: ViewHeaderActionProps) {
  return (
    <button
      className={`clipinsights__iconBtn${danger ? ' clipinsights__iconBtn--danger' : ''}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
    >
      {children}
      <span className="clipinsights__btnTooltip">{label}</span>
    </button>
  );
}

interface ViewHeaderProps {
  icon: ReactNode;
  title: string;
  actions?: ReactNode;
  onClose: () => void;
}

export function ViewHeader({ icon, title, actions, onClose }: ViewHeaderProps) {
  return (
    <div className="clipinsights__viewHeader">
      <span className="clipinsights__viewIcon">{icon}</span>
      <h2 className="clipinsights__viewTitle">{title}</h2>
      <div className="clipinsights__viewActions">
        {actions}
        <ViewHeaderAction label="Close" onClick={onClose}>
          <CloseIcon />
        </ViewHeaderAction>
      </div>
    </div>
  );
}
