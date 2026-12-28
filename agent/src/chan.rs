//! One data channel to a browser, whichever transport carries it: GStreamer's
//! webrtcbin or str0m (`rtc.rs`). Everything above the transport (input,
//! clipboard, files) uses this type.

use gst::glib;
use gst::prelude::*;
use gst_webrtc::{WebRTCDataChannel, WebRTCDataChannelState};

use crate::collab::Chan;
use crate::rtc;

#[derive(Clone)]
pub enum DataChan {
    Gst(WebRTCDataChannel),
    Rtc(rtc::Channel),
}

impl Chan for DataChan {
    fn open(&self) -> bool {
        match self {
            Self::Gst(dc) => dc.ready_state() == WebRTCDataChannelState::Open,
            Self::Rtc(c) => c.is_open(),
        }
    }
    fn send(&self, text: &str) {
        match self {
            Self::Gst(dc) => dc.send_string(Some(text)),
            Self::Rtc(c) => c.send(false, text.as_bytes().to_vec()),
        }
    }
}

impl DataChan {
    pub fn send_data(&self, data: &[u8]) {
        match self {
            Self::Gst(dc) => dc.send_data(Some(&glib::Bytes::from(data))),
            Self::Rtc(c) => c.send(true, data.to_vec()),
        }
    }

    /// Bytes given to the channel that haven't left yet.
    pub fn buffered(&self) -> u64 {
        match self {
            Self::Gst(dc) => dc.property::<u64>("buffered-amount"),
            Self::Rtc(c) => c.buffered(),
        }
    }

    // The handlers get the channel as an argument: one that kept its own copy
    // would keep the channel alive for ever.

    pub fn on_open(&self, f: impl Fn(&DataChan) + Send + Sync + 'static) {
        match self {
            Self::Gst(dc) => {
                dc.connect_on_open(move |dc| f(&Self::Gst(dc.clone())));
            }
            Self::Rtc(c) => c.on_open(move |c| f(&Self::Rtc(c.clone()))),
        }
    }

    pub fn on_text(&self, f: impl Fn(&DataChan, &str) + Send + Sync + 'static) {
        match self {
            Self::Gst(dc) => {
                dc.connect_on_message_string(move |dc, text| {
                    if let Some(text) = text {
                        f(&Self::Gst(dc.clone()), text);
                    }
                });
            }
            Self::Rtc(c) => c.on_text(move |c, text| f(&Self::Rtc(c.clone()), text)),
        }
    }

    pub fn on_data(&self, f: impl Fn(&DataChan, &[u8]) + Send + Sync + 'static) {
        match self {
            Self::Gst(dc) => {
                dc.connect_on_message_data(move |dc, data| {
                    if let Some(data) = data {
                        f(&Self::Gst(dc.clone()), data);
                    }
                });
            }
            Self::Rtc(c) => c.on_data(move |c, data| f(&Self::Rtc(c.clone()), data)),
        }
    }
}
