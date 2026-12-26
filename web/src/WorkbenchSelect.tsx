import { Select } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";

export type WorkbenchOption = { value: string; label: string; disabled?: boolean };

/** 동일 선택 패턴: 키보드 탐색, 포커스 복귀와 화면 경계 처리는 Base UI가 담당한다. */
export function WorkbenchSelect({ options, value, onChange, label, disabled, placeholder = "선택" }: {
  options: readonly WorkbenchOption[];
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
  placeholder?: string;
}) {
  return <Select.Root<string> value={value} disabled={disabled} items={options}
    onValueChange={next => { if (next !== null) onChange(next); }}>
    <Select.Trigger className="wb-select-trigger" aria-label={label}>
      <Select.Value>{options.find(option => option.value === value)?.label ?? placeholder}</Select.Value>
      <Select.Icon><ChevronDown size={15} aria-hidden="true" /></Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Positioner className="wb-popup-positioner" sideOffset={5} alignItemWithTrigger={false}>
        <Select.Popup className="wb-popup wb-select-popup">
          <Select.List>
            {options.map(option => <Select.Item key={option.value} value={option.value}
              disabled={option.disabled} className="wb-select-item">
              <Select.ItemText>{option.label}</Select.ItemText>
              <Select.ItemIndicator><Check size={15} aria-hidden="true" /></Select.ItemIndicator>
            </Select.Item>)}
          </Select.List>
        </Select.Popup>
      </Select.Positioner>
    </Select.Portal>
  </Select.Root>;
}
