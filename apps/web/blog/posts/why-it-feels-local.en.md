---
title: Shaving milliseconds off a remote desktop
description: We spent a good part of December on Tabdoor's latency. Here's what we changed, one bug that's easy to miss, and how to measure your own connection.
date: 2026-12-25
category: launch
cover: speed
---

We spent a good part of December on latency. Most of the changes are small. One of them fixed a timestamp bug that's easy to miss, so it's worth writing down.

First, the mouse pointer, since it affects the feel more than anything else. The video Tabdoor sends you has no pointer in it. The agent just tells your browser whether to show an arrow, a hand or a text cursor, and the browser changes your own pointer to match. So when you wave the mouse around, you're looking at your local pointer, and it doesn't matter where the server is. Clicks and typing still have to wait for a round trip.

## Mouse moves were sitting around for up to 16 ms

The server still needs to hear about mouse moves, or hovering and dragging wouldn't work. We used to send them in step with the screen refresh, which on a 60 Hz screen could hold a move back for about 16 ms.

Now we send them as they come in, at most one every 4 ms. Chrome and Edge save up ordinary mouse move events until the next frame, but they also have one called `pointerrawupdate` that doesn't wait, so we switched to that. While you're dragging there's no limit and every point gets sent. Otherwise a curve drawn in a paint program would come out the other end as a few straight lines.

## Timestamps that were a few milliseconds early

This one is Linux only.

Every video frame carries a timestamp, and the browser uses those to judge how steady the network is. If it looks unsteady, it buffers more. The capture component we use, `ximagesrc`, stamps each frame with the time it was *supposed* to be captured. The capture really finishes later than that: 3 to 5 ms on average, 10 to 30 at worst, and by a different amount each time. To the browser that looked like a jittery connection, so it buffered more. There was nothing wrong with the network.

The fix was to stamp the frame once the capture is done. We tested it in our lab with a page that keeps typing. The median time from a change to seeing it on screen dropped by 5 to 7 ms. On a simulated bad link (75 ms delay, 2% loss, 3 Mbit/s) it dropped by 18. CPU, frame rate and bitrate didn't change.

## Should packet loss lower the bitrate?

The usual answer is yes. Then we ran into a connection that lost around 10% of its packets all the time, with a perfectly flat round-trip time. The bitrate went all the way down to 300 kbps, the picture got blurry, and the packets kept getting lost anyway. Some VPN tunnels are like that. They drop packets no matter how slowly you send.

So now we look at the round-trip time too. If it hasn't grown, nothing is backed up, and we keep the bitrate and resend what was lost. If it's growing as well, we slow down. Above 30% loss we slow down regardless.

If a direct connection keeps losing a lot (6% or more for 15 seconds) and your plan includes the relay, Tabdoor will switch over and try it, then switch back if it isn't much better. If you'd rather it didn't, the connection menu has a new option as of today: "Direct only (never the relay)".

## Measuring yours

Once you're connected, press `Ctrl+Alt+Shift+S`. Somewhere in the stats you'll find this (it's one line, split here to fit):

```
latency 48 ms (p95 70)
  = net 30 + decode 12 + display 6
```

The numbers are made up. `net` runs from capture until the data reaches your browser, `decode` is buffering plus decoding, and `display` is waiting for the screen to refresh. A still screen gives you nothing to measure, so drag a window around first. Firefox doesn't show this one yet.

Two caveats. It doesn't include the time your click takes to reach the server, so look at the RTT next to it as well. And we line up the two clocks by assuming both directions are equally fast, so if yours aren't, the number will be off.

The scripts we use to compare changes are in the `bench` folder of [the repo](https://github.com/Nearpane/nearpane). They can fake all sorts of bad networks, if you want to play with that.

## The rest is distance

If your server is across an ocean, a click takes as long as it takes, and we can't do anything about that. If you get to choose, a closer data centre will do more for you than any setting. If you don't, try "Less delay" in the connection menu. The picture gets a bit softer.

If you haven't used Tabdoor, you can [sign up](/signup) and run one command on your server to try it. It's free during the beta. And if something feels slow, paste those numbers into an issue on [GitHub](https://github.com/Nearpane/nearpane) so we know where to start looking.
