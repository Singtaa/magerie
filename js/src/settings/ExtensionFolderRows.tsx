// Settings > Integrations, under its own Extensions heading: each folder the
// person let an extension open and save files in (or, for a yes from before
// 26 Nov, save only) (docs/develop-your-own-tool.md Part 8,
// "The folder grant"), its full path, and a Remove drawn as its neighbours'
// buttons are. The page shows the heading only once there is a grant.

import React from "react"
import { Button, SettingsRow } from "../components"
import type { AppSettings, ExtensionFolderGrant } from "./types"

export interface ExtensionFolderRowsProps {
    grants: readonly ExtensionFolderGrant[]
    onSettingsChange: (partial: Partial<AppSettings>) => void
}

export function ExtensionFolderRows({ grants, onSettingsChange }: ExtensionFolderRowsProps): React.ReactElement {
    return (
        <>
            {grants.map((grant, i) => (
                <SettingsRow
                    key={`${grant.extension}\n${grant.folder}`}
                    testID={`settings-extension-folder-${i}`}
                    label={`${grant.name}: ${grant.opens ? "opens and saves in" : "saves in"}`}
                    description={grant.folder}
                >
                    <Button
                        label="Remove"
                        variant="outline"
                        testID={`settings-extension-folder-${i}-remove`}
                        onPress={() => onSettingsChange({ extensionFolderGrants: grants.filter(g => g !== grant) })}
                    />
                </SettingsRow>
            ))}
        </>
    )
}
