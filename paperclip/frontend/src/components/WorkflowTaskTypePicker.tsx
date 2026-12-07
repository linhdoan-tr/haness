import { useId, useMemo, useState } from "react";
import { workflowTaskTypeGroups } from "@paperclipai/shared";
import { Input } from "./ui/input";
import { SelectPopover, SelectPopoverItem } from "./ui/select";

export function WorkflowTaskTypePicker({ id, value, onChange, existingTypes, disabled, helpText = "Choose a task type or search to add your own." }: {
  id: string; value: string; onChange: (value: string) => void; existingTypes: readonly string[]; disabled?: boolean; helpText?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const groupId = useId();
  const groups = useMemo(() => workflowTaskTypeGroups([...existingTypes, value]), [existingTypes, value]);
  const term = search.trim();
  const key = term.toLocaleLowerCase();
  const filtered = groups.map(group => ({
    ...group,
    types: group.types.filter(type => !key || type.toLocaleLowerCase().includes(key) || group.label.toLocaleLowerCase().includes(key)),
  })).filter(group => group.types.length);
  const exact = groups.flatMap(group => group.types).find(type => type.toLocaleLowerCase() === key);
  const choose = (type: string) => { onChange(type); setOpen(false); };

  return <div className="space-y-1.5">
    <SelectPopover id={id} aria-label="Task type" value={value} displayValue={value} disabled={disabled} open={open}
      onOpenChange={next => { setOpen(next); if (next) setSearch(""); }}>
      <div className="border-b p-2">
        <Input aria-label="Search task types" placeholder="Search task types or enter your own…" value={search} maxLength={120}
          onChange={event => setSearch(event.target.value)} onKeyDown={event => {
            if (event.key === "Enter" && term) { event.preventDefault(); choose(exact ?? term); }
          }} />
      </div>
      <div role="listbox" aria-label="Task types" className="max-h-72 overflow-y-auto p-1">
        {filtered.map((group, index) => <div key={group.label} role="group" aria-labelledby={`${groupId}-${index}`}>
          <p id={`${groupId}-${index}`} className="px-2 py-2 text-xs font-medium text-muted-foreground">{group.label}</p>
          {group.types.map(type => <SelectPopoverItem key={type} selected={type.toLocaleLowerCase() === value.toLocaleLowerCase()} onClick={() => choose(type)}>{type}</SelectPopoverItem>)}
        </div>)}
        {term && !exact && <SelectPopoverItem selected={false} onClick={() => choose(term)}>Use “{term}”</SelectPopoverItem>}
      </div>
    </SelectPopover>
    <p className="text-xs text-muted-foreground">{helpText}</p>
  </div>;
}
