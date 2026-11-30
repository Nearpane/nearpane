//! The tray on Windows: a notification-area icon. Its window messages are
//! pumped on this thread; status changes arrive from the watcher thread.

use super::{Action, Entry, View};
use anyhow::{Context, Result};
use std::collections::HashMap;
use std::sync::mpsc;
use tray_icon::menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, MsgWaitForMultipleObjects, PeekMessageW, TranslateMessage, MSG, PM_REMOVE, QS_ALLINPUT,
};

fn icon(view: &View) -> Result<Icon> {
    Ok(Icon::from_rgba(super::icon_rgba(view), 32, 32)?)
}

/// A menu for this view, and what each of its items does.
fn menu(view: &View) -> Result<(Menu, HashMap<MenuId, Action>)> {
    let menu = Menu::new();
    let mut actions = HashMap::new();
    for e in super::entries(view) {
        match e {
            Entry::Separator => menu.append(&PredefinedMenuItem::separator())?,
            Entry::Label(text) => menu.append(&MenuItem::new(text, false, None))?,
            Entry::Item(text, action) => {
                let item = MenuItem::new(text, true, None);
                actions.insert(item.id().clone(), action);
                menu.append(&item)?;
            }
        }
    }
    Ok((menu, actions))
}

fn show(tray: &TrayIcon, view: &View) -> Result<HashMap<MenuId, Action>> {
    let (m, actions) = menu(view)?;
    tray.set_menu(Some(Box::new(m)));
    tray.set_icon(Some(icon(view)?))?;
    tray.set_tooltip(Some(super::headline(view)))?;
    Ok(actions)
}

pub fn run(profile: String) -> Result<()> {
    // Started at login from the Run key: no console window to keep.
    // SAFETY: detaching from our console has no preconditions.
    unsafe { windows_sys::Win32::System::Console::FreeConsole() };

    let mut view: View = None;
    let (m, mut actions) = menu(&view)?;
    let tray = TrayIconBuilder::new()
        .with_menu(Box::new(m))
        .with_icon(icon(&view)?)
        .with_tooltip(super::headline(&view))
        .build()
        .context("show the tray icon")?;

    let (tx, rx) = mpsc::channel();
    super::watch(profile.clone(), move |v| {
        let _ = tx.send(v);
    });
    let mut msg: MSG = unsafe { std::mem::zeroed() };
    loop {
        // Window messages for the icon and its menu.
        // SAFETY: msg is a valid MSG to fill; null hwnd means this thread's.
        while unsafe { PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) } != 0 {
            // SAFETY: msg was just filled by PeekMessageW.
            unsafe {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        while let Ok(ev) = MenuEvent::receiver().try_recv() {
            if let Some(&action) = actions.get(ev.id()) {
                if !super::act(&profile, &view, action) {
                    return Ok(());
                }
            }
        }
        while let Ok(v) = rx.try_recv() {
            view = v;
            match show(&tray, &view) {
                Ok(a) => actions = a,
                Err(e) => tracing::warn!("tray: {e:#}"),
            }
        }
        // Until a message comes, or 200 ms (for status changes and menu events).
        // SAFETY: no handles to wait on.
        unsafe { MsgWaitForMultipleObjects(0, std::ptr::null(), 0, 200, QS_ALLINPUT) };
    }
}
