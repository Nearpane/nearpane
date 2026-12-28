//! The tray on Linux: a StatusNotifierItem (KDE, XFCE, Cinnamon, …; GNOME
//! with the AppIndicator extension, which Ubuntu ships on).

use super::{Entry, View};
use anyhow::{Context, Result};
use ksni::blocking::TrayMethods;

struct Tray {
    profile: String,
    view: View,
}

impl ksni::Tray for Tray {
    fn id(&self) -> String {
        "tabdoor-agent".into()
    }

    fn title(&self) -> String {
        "Tabdoor".into()
    }

    fn category(&self) -> ksni::Category {
        ksni::Category::ApplicationStatus
    }

    fn status(&self) -> ksni::Status {
        // "NeedsAttention" makes some panels show it even when they hide icons.
        match &self.view {
            Some(s) if s.viewer.is_some() => ksni::Status::NeedsAttention,
            _ => ksni::Status::Active,
        }
    }

    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        let mut data = super::icon_rgba(&self.view);
        for px in data.chunks_exact_mut(4) {
            px.rotate_right(1); // RGBA to ARGB
        }
        vec![ksni::Icon { width: 32, height: 32, data }]
    }

    fn tool_tip(&self) -> ksni::ToolTip {
        ksni::ToolTip { title: super::headline(&self.view), ..Default::default() }
    }

    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        use ksni::menu::{MenuItem, StandardItem};
        super::entries(&self.view)
            .into_iter()
            .map(|e| match e {
                Entry::Separator => MenuItem::Separator,
                Entry::Label(label) => StandardItem { label, enabled: false, ..Default::default() }.into(),
                Entry::Item(label, action) => StandardItem {
                    label,
                    activate: Box::new(move |t: &mut Self| {
                        if !super::act(&t.profile, &t.view, action) {
                            std::process::exit(0);
                        }
                    }),
                    ..Default::default()
                }
                .into(),
            })
            .collect()
    }
}

pub fn run(profile: String) -> Result<()> {
    let tray = Tray { profile: profile.clone(), view: None };
    // Assume a tray host: at login the panel may come up after us.
    let handle = tray.assume_sni_available(true).spawn().context("show the tray icon (is there a D-Bus session?)")?;
    super::watch(profile, move |view| {
        handle.update(|t: &mut Tray| t.view = view);
    });
    loop {
        std::thread::park();
    }
}
