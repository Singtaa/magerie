export interface SelectOption {
    label: string
    value: string
    /** A registered icon name (`ui-*`), drawn 16 px before the label. */
    icon?: string
}

export interface SelectMenuProps {
    options: SelectOption[]
    /** Shown selected. */
    currentValue: string
    onSelect: (value: string) => void
    /** Default 26. */
    optionHeight?: number
    /** Default fontSizeMd; node contexts pass fontSizeLg. */
    fontSize?: number
    /** Scrolls past it. Default 300. */
    maxHeight?: number
    /** Omit to size to the container. */
    width?: number
    testID?: string
}

export interface SelectProps {
    value: string
    options: SelectOption[]
    onChange: (value: string) => void
    disabled?: boolean
    /** When `value` matches no option. */
    placeholder?: string
    /** Default 26. */
    height?: number
    /** Trigger and menu. Default fontSizeMd. */
    fontSize?: number
    testID?: string
}
