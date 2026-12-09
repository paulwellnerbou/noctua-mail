//! Notifications of the packaged macOS app.
//!
//! The notification plugin waits for the click on each notification on a
//! thread of its own and asks the system twice a second whether the
//! notification is still there, for as long as it stays in Notification
//! Center. Mail notifications stay there for days. Here a notification
//! carries what a click on it opens and the system reports every click to one
//! delegate, so a notification that was shown costs nothing.

// `NSUserNotificationCenter` is what the plugin shows notifications through
// as well. UserNotifications, its successor, asks the user for permission
// first and is untested with an app that is not signed by a developer.
#![allow(deprecated)]

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{
    NSDictionary, NSString, NSUserNotification, NSUserNotificationActivationType,
    NSUserNotificationCenter, NSUserNotificationCenterDelegate, NSUUID,
};

use crate::{NotificationClick, NOTIFICATION_ORIGIN, NOTIFICATION_TARGET};

/// Takes a click and says whether a page was told what to open.
type ClickHandler = Box<dyn Fn(&NotificationClick) -> bool>;

define_class!(
    // SAFETY: `NSObject` has no subclassing requirements, and the class does
    // not implement `Drop`.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "NoctuaNotificationClicks"]
    #[ivars = ClickHandler]
    struct ClickDelegate;

    unsafe impl NSObjectProtocol for ClickDelegate {}

    unsafe impl NSUserNotificationCenterDelegate for ClickDelegate {
        #[unsafe(method(userNotificationCenter:didActivateNotification:))]
        fn did_activate(&self, center: &NSUserNotificationCenter, notification: &NSUserNotification) {
            if notification.activationType() != NSUserNotificationActivationType::ContentsClicked {
                return;
            }
            let Some(click) = click_of(notification) else {
                return;
            };
            // A click that reached no page leaves the notification in
            // Notification Center, where it can be clicked again.
            if (self.ivars())(&click) {
                center.removeDeliveredNotification(notification);
            }
        }
    }
);

/// The notification centre of this app. A program outside an app bundle has
/// none, although the binding declares it as always there.
fn center() -> Result<Retained<NSUserNotificationCenter>, String> {
    let center: Option<Retained<NSUserNotificationCenter>> =
        unsafe { msg_send![NSUserNotificationCenter::class(), defaultUserNotificationCenter] };
    center.ok_or_else(|| "This app has no notification centre.".to_string())
}

fn notification_for(title: &str, body: &str, click: &NotificationClick) -> Retained<NSUserNotification> {
    let notification = NSUserNotification::new();
    // The system removes a notification by its identifier, and those without
    // one all have the same.
    notification.setIdentifier(Some(&NSUUID::new().UUIDString()));
    notification.setTitle(Some(&NSString::from_str(title)));
    notification.setInformativeText(Some(&NSString::from_str(body)));
    // A click on the notification itself is all there is to do with it.
    notification.setHasActionButton(false);
    let origin = NSString::from_str(&click.origin);
    // As JSON text: the user info takes property-list values only, and JSON's
    // `null` is none.
    let target = NSString::from_str(&click.target.to_string());
    let info = NSDictionary::<NSString, AnyObject>::from_slices(
        &[&*NSString::from_str(NOTIFICATION_ORIGIN), &*NSString::from_str(NOTIFICATION_TARGET)],
        &[&**origin, &**target],
    );
    // SAFETY: strings are property-list values.
    unsafe { notification.setUserInfo(Some(&info)) };
    notification
}

/// What `notification_for` put into a notification. None for a notification
/// that carries nothing, as those of the plugin do.
fn click_of(notification: &NSUserNotification) -> Option<NotificationClick> {
    let info = notification.userInfo()?;
    let text = |key: &str| {
        let value = info.objectForKey(&NSString::from_str(key))?;
        Some(value.downcast::<NSString>().ok()?.to_string())
    };
    Some(NotificationClick {
        origin: text(NOTIFICATION_ORIGIN)?,
        target: serde_json::from_str(&text(NOTIFICATION_TARGET)?).ok()?,
    })
}

/// Shows a notification. A click on it reaches the handler of `on_click` as
/// `click`, also after the app was started anew.
pub fn show(title: &str, body: &str, click: &NotificationClick) -> Result<(), String> {
    center()?.deliverNotification(&notification_for(title, body, click));
    Ok(())
}

/// Hands every click on a notification of this app to `handler`, which says
/// whether a page was told what to open.
pub fn on_click(handler: impl Fn(&NotificationClick) -> bool + 'static) -> Result<(), String> {
    let main_thread =
        MainThreadMarker::new().ok_or("Notification clicks are reported on the main thread.")?;
    let center = center()?;
    let delegate = ClickDelegate::alloc(main_thread).set_ivars(Box::new(handler) as ClickHandler);
    let delegate: Retained<ClickDelegate> = unsafe { msg_send![super(delegate), init] };
    unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&*delegate))) };
    // The centre does not keep its delegate alive, and clicks arrive for as
    // long as the app runs.
    std::mem::forget(delegate);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn click(target: serde_json::Value) -> NotificationClick {
        NotificationClick {
            origin: "https://mail.example.com".to_string(),
            target,
        }
    }

    #[test]
    fn a_notification_carries_its_click() {
        for target in [
            serde_json::json!({
                "url": "/?accountId=a1&messageId=%3Cm1%40example.com%3E",
                "messageId": "<quote\"apostrophe'backslash\\@example.com>",
                "accountId": null,
            }),
            serde_json::json!({ "url": "/?q=Grüße \u{1F989}\u{2028}" }),
            serde_json::Value::Null,
        ] {
            let click = click(target);
            let notification = notification_for("New mail", "Quarterly report", &click);
            assert_eq!(click_of(&notification), Some(click));
        }
    }

    #[test]
    fn a_notification_shows_its_title_and_body() {
        let notification = notification_for("New mail", "Quarterly report", &click(serde_json::json!({})));
        assert_eq!(notification.title().unwrap().to_string(), "New mail");
        assert_eq!(notification.informativeText().unwrap().to_string(), "Quarterly report");
        assert!(!notification.hasActionButton());
    }

    #[test]
    fn every_notification_has_an_identifier_of_its_own() {
        let click = click(serde_json::json!({}));
        let identifier =
            || notification_for("New mail", "Quarterly report", &click).identifier().unwrap().to_string();
        assert_ne!(identifier(), identifier());
    }

    #[test]
    fn a_notification_of_another_kind_carries_no_click() {
        let plain = NSUserNotification::new();
        assert_eq!(click_of(&plain), None);

        let unreadable = NSUserNotification::new();
        let info = NSDictionary::<NSString, AnyObject>::from_slices(
            &[&*NSString::from_str(NOTIFICATION_ORIGIN), &*NSString::from_str(NOTIFICATION_TARGET)],
            &[&**NSString::from_str("https://mail.example.com"), &**NSString::from_str("{")],
        );
        unsafe { unreadable.setUserInfo(Some(&info)) };
        assert_eq!(click_of(&unreadable), None);
    }
}
