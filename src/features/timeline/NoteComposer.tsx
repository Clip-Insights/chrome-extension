import { useState } from 'react';
import { AddNoteIcon } from '@/ui/icons';
import { BtnTooltip } from '@/ui/components/BtnTooltip';
import { useToast } from '@/ui/toast/ToastContext';

interface NoteComposerProps {
  onAddNote: (text: string) => Promise<void>;
  maxChars: number;
}

export function NoteComposer({ onAddNote, maxChars }: NoteComposerProps) {
  const { show } = useToast();
  const [value, setValue] = useState('');

  const acceptText = (text: string) => {
    if (maxChars > 0 && text.length > maxChars) {
      setValue(text.slice(0, maxChars));
      show(`Note trimmed to your plan's ${maxChars}-character limit.`, 'info');
      return;
    }
    setValue(text);
  };

  const submit = async () => {
    const text = value.trim();
    if (!text) {
      show('Please enter a note first.', 'info');
      return;
    }
    try {
      await onAddNote(text);
    } catch {
      return;
    }
    setValue('');
  };

  return (
    <div className="clipinsights__input-container">
      <textarea
        id="clipinsights__noteInput"
        placeholder="Add a note"
        value={value}
        onChange={(e) => acceptText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <button className="clipinsights__button" id="clipinsights__addNoteBtn" onClick={() => void submit()}>
        <AddNoteIcon />
        <BtnTooltip label="Add note" shortcut="Enter" />
      </button>
    </div>
  );
}
