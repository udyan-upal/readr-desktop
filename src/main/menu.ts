import { Menu, type MenuItemConstructorOptions } from 'electron'

export interface MenuActions {
	openPdf: () => void
}

export function installMenu(actions: MenuActions): void {
	const isMac = process.platform === 'darwin'

	const fileMenu: MenuItemConstructorOptions = {
		label: 'File',
		submenu: [
			{
				label: 'Open PDF…',
				accelerator: 'CmdOrCtrl+O',
				click: () => actions.openPdf(),
			},
			{ type: 'separator' },
			isMac ? { role: 'close' } : { role: 'quit' },
		],
	}

	const template: MenuItemConstructorOptions[] = [
		...(isMac ? [{ role: 'appMenu' as const }] : []),
		fileMenu,
		{ role: 'editMenu' },
		{ role: 'viewMenu' },
		{ role: 'windowMenu' },
	]

	Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
