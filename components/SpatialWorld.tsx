"use client";

import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import Link from "next/link";
import { arrows, directions, neighbor, roomDestination, roomHref, roomIds, rooms, type Direction, type RoomAnchor, type RoomId } from "@/data/spatialRooms";
import MriScrollJourney from "./MriScrollJourney";
import SpatialEtfRoom from "./SpatialEtfRoom";
import GrantedRoom from "./GrantedRoom";
import SpatialEntrance from "./SpatialEntrance";
import DestinationPreview from "./DestinationPreview";
import RoomCreature from "./RoomCreature";
import LivingCursor from "./LivingCursor";
import { AmbientMotionProvider, useAmbientMotion } from "@/lib/useAmbientMotion";
import { useScrollChoreography } from "@/lib/useScrollChoreography";
import { useSceneBackdrop } from "@/lib/useSceneBackdrop";
import { useRoomSmoothScroll } from "@/lib/useRoomSmoothScroll";
import styles from "./SpatialWorld.module.css";

type Mode = { kind: "idle" } | { kind: "map" } | { kind: "travel"; from: RoomId; to: RoomId };
type World = { room: RoomId; visited: RoomId[]; mode: Mode };
const HOLD_MS = 1050;
const PREPARE_AFTER_MS = 420;
function travelFrames(x: number, y: number, incoming: boolean): Keyframe[] {
  const stretchX = x ? .065 : -.025;
  const stretchY = y ? .065 : -.025;
  // Sample the original quartic slide and stretch once. The browser plays the
  // transform on the compositor without recalculating two panels on every tick.
  return Array.from({ length: 45 }, (_, i) => {
    const t = i / 44;
    const easeInOut = (p: number) => p < .5 ? 8 * p ** 4 : 1 - 8 * (1 - p) ** 4;
    const position = (incoming ? 1 : 0) - easeInOut(t);
    const stretch = incoming
      ? (1 - Math.max(0, (t * 880 - 300) / 580)) ** 4
      : easeInOut(Math.min(1, t * 880 / 380));
    return { transform: `translate3d(${position * x}px, ${position * y}px, 0) scale(${1 + stretchX * stretch}, ${1 + stretchY * stretch})` };
  });
}
const gatePaths: Record<Direction, string> = {
  left: "M7 8 Q169 150 7 292",
  right: "M93 8 Q-69 150 93 292",
  up: "M8 7 Q150 169 292 7",
  down: "M8 93 Q150 -69 292 93",
};
const gateEdgePaths: Record<Direction, string> = {
  left: "H0 V8",
  right: "H100 V8",
  up: "V0 H8",
  down: "V100 H8",
};

const RoomPanel = memo(function RoomPanel({ id, active, entering, visible, hasEntered }: {
  id: RoomId; active: boolean; entering: boolean; visible: boolean; hasEntered: boolean;
}) {
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const panel = useRef<HTMLElement | null>(null);
  const awaitingEntry = useRef(false);
  useAmbientMotion(active, undefined, panel);
  useRoomSmoothScroll(active, scrollRoot);
  useScrollChoreography(active, scrollRoot);
  useSceneBackdrop((id === "entrance" || id === "granted") && (active || entering), scrollRoot);
  useLayoutEffect(() => { if (entering) awaitingEntry.current = true; }, [entering]);
  useEffect(() => {
    if (!active || !scrollRoot || !awaitingEntry.current) return;
    awaitingEntry.current = false;
    // Child listeners are installed and the travel transform has been cleared.
    // Refresh before the world's deferred room/chapter focus runs.
    scrollRoot.dispatchEvent(new Event("spatial:entered"));
  }, [active, scrollRoot]);
  // Prepare the incoming story at scroll zero while its panel remains inert.
  const contentActive = active || entering;
  return <section data-panel={id} data-active={active} hidden={!visible} aria-hidden={!active}
    aria-label={rooms[id].label} className={styles.panel}
    ref={element => { panel.current = element; if (element) element.inert = !active; }}>
    <div ref={setScrollRoot} className={styles.scroller} data-room-scroll={id}>
      {id === "entrance" && <SpatialEntrance active={contentActive} scrollRoot={scrollRoot} />}
      {id === "mri" && <MriScrollJourney active={contentActive} scrollRoot={scrollRoot} />}
      {id === "etf" && <SpatialEtfRoom active={contentActive} scrollRoot={scrollRoot} />}
      {id === "granted" && <GrantedRoom active={contentActive} scrollRoot={scrollRoot} hasEntered={hasEntered} />}
    </div>
  </section>;
});

export default function SpatialWorld({ initialRoom }: { initialRoom: RoomId }) {
  const [world, setWorld] = useState<World>({ room: initialRoom, visited: [initialRoom], mode: { kind: "idle" } });
  const [preparedRoom, setPreparedRoom] = useState<RoomId | null>(null);
  const [reduced, setReduced] = useState(false);
  const [idlePaused, setIdlePaused] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const mapButton = useRef<HTMLButtonElement>(null);
  const worldRef = useRef(world);
  const reducedRef = useRef(false);
  const hoveredEdge = useRef<Direction | null>(null);
  const blockedEdge = useRef<Direction | null>(null);
  const holdTimer = useRef(0);
  const prepareTimer = useRef(0);
  const hold = useRef<{ direction: Direction; edge: HTMLElement } | null>(null);
  const preview = useRef<HTMLElement | null>(null);
  const inhibitedUntil = useRef(0);
  const finishTravel = useRef<(() => void) | null>(null);
  const pendingRoomFocus = useRef<RoomId | null>(null);
  const pendingRoomAnchor = useRef<RoomAnchor | undefined>(undefined);
  const lastLocation = useRef("");
  worldRef.current = world;

  useEffect(() => {
    try { setIdlePaused(localStorage.getItem("sj-idle-motion") === "paused"); } catch { /* Storage can be unavailable in private contexts. */ }
  }, []);

  const toggleIdle = () => setIdlePaused(paused => {
    try { localStorage.setItem("sj-idle-motion", paused ? "playing" : "paused"); } catch { /* The control still works for this visit. */ }
    return !paused;
  });

  const cancelHold = useCallback(() => {
    const pending = hold.current;
    if (!pending) return;
    window.clearTimeout(holdTimer.current);
    window.clearTimeout(prepareTimer.current);
    delete pending.edge.dataset.winding;
    pending.edge.dataset.charging = "false";
    if (preview.current) {
      preview.current.hidden = true;
      delete preview.current.dataset.winding;
      delete preview.current.dataset.destinationPreview;
      preview.current = null;
    }
    hold.current = null;
  }, []);

  const focusRoom = useCallback((id: RoomId) => {
    const panel = root.current?.querySelector<HTMLElement>(`[data-panel="${id}"]`);
    const anchor = pendingRoomAnchor.current;
    pendingRoomAnchor.current = undefined;
    const destination = anchor ? panel?.querySelector<HTMLElement>(anchor) : null;
    const heading = destination
      ? destination.querySelector<HTMLElement>("h1, h2") ?? destination
      : panel?.querySelector<HTMLElement>("[data-room-heading], h1");
    destination?.scrollIntoView({ block: "start", behavior: "auto" });
    if (heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }, []);

  const navigate = useCallback((to: RoomId, fromHistory = false, anchor?: RoomAnchor) => {
    const current = worldRef.current;
    if (current.mode.kind === "travel" && !fromHistory) return;
    cancelHold();
    blockedEdge.current = hoveredEdge.current;
    const from = current.mode.kind === "travel" ? current.mode.to : current.room;
    pendingRoomAnchor.current = anchor;
    const next: World = {
      room: from,
      visited: current.visited.includes(to) ? current.visited : [...current.visited, to],
      mode: { kind: "travel", from, to },
    };
    worldRef.current = next;
    setWorld(next);
    const href = roomHref(to) + (anchor ?? "");
    if (!fromHistory && href !== location.pathname + location.search + location.hash) {
      window.history.pushState(null, "", href);
      lastLocation.current = location.href;
    }
  }, [cancelHold]);

  const followLink = (event: MouseEvent<HTMLAnchorElement>, id: RoomId, anchor?: RoomAnchor) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigate(id, false, anchor);
  };

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => { reducedRef.current = media.matches; setReduced(media.matches); if (media.matches) finishTravel.current?.(); };
    change();
    media.addEventListener("change", change);
    const previousRestoration = history.scrollRestoration;
    history.scrollRestoration = "manual";
    const onHistory = () => {
      const location = window.location;
      if (lastLocation.current === location.href) return;
      lastLocation.current = location.href;
      const target = roomDestination(location.search, location.hash);
      if (target.anchor || worldRef.current.mode.kind === "travel" || target.room !== worldRef.current.room || !location.hash) {
        navigate(target.room, true, target.anchor);
      }
    };
    window.addEventListener("popstate", onHistory);
    window.addEventListener("hashchange", onHistory);
    if (lastLocation.current !== window.location.href) {
      lastLocation.current = window.location.href;
      const target = roomDestination(window.location.search, window.location.hash);
      if (target.anchor || target.room !== worldRef.current.room) navigate(target.room, true, target.anchor);
    }
    return () => {
      media.removeEventListener("change", change);
      window.removeEventListener("popstate", onHistory);
      window.removeEventListener("hashchange", onHistory);
      history.scrollRestoration = previousRestoration;
    };
  }, [navigate]);

  useLayoutEffect(() => {
    if (world.mode.kind !== "travel") return;
    const trip = world.mode;
    const outgoing = root.current?.querySelector<HTMLElement>(`[data-panel="${trip.from}"]`);
    const incoming = root.current?.querySelector<HTMLElement>(`[data-panel="${trip.to}"]`);
    const incomingScroll = incoming?.querySelector<HTMLElement>("[data-room-scroll]");
    // Reset after the hidden panel is mounted, before its first transition paint.
    if (incomingScroll && (trip.from !== trip.to || !pendingRoomAnchor.current)) { incomingScroll.scrollTop = 0; incomingScroll.scrollLeft = 0; }
    let live = true;
    const complete = () => {
      if (!live) return;
      live = false;
      const next: World = { room: trip.to, visited: worldRef.current.visited, mode: { kind: "idle" } };
      pendingRoomFocus.current = trip.to;
      worldRef.current = next;
      setWorld(next);
      inhibitedUntil.current = performance.now() + 300;
    };
    finishTravel.current = complete;
    if (!outgoing || !incoming || !incoming.animate || reducedRef.current || trip.from === trip.to) {
      complete();
      return () => { live = false; finishTravel.current = null; };
    }
    const dx = rooms[trip.to].x - rooms[trip.from].x;
    const dy = rooms[trip.to].y - rooms[trip.from].y;
    const length = Math.max(Math.abs(dx), Math.abs(dy), 1);
    const x = dx / length * window.innerWidth;
    const y = dy / length * window.innerHeight;
    const options: KeyframeAnimationOptions = { duration: 880, fill: "both" };
    const departure = outgoing.animate(travelFrames(x, y, false), options);
    const arrival = incoming.animate(travelFrames(x, y, true), options);
    // Soften only the meeting edge. The later sibling paints in front even
    // when a return trip reverses the ordering of two previously visited rooms.
    const incomingOnTop = Boolean(outgoing.compareDocumentPosition(incoming) & Node.DOCUMENT_POSITION_FOLLOWING);
    const front = incomingOnTop ? incoming : outgoing;
    const edgeDirection = incomingOnTop ? 1 : -1;
    front.dataset.travelEdge = Math.abs(x) >= Math.abs(y)
      ? (x * edgeDirection > 0 ? "left" : "right")
      : (y * edgeDirection > 0 ? "top" : "bottom");
    arrival.onfinish = complete;
    window.addEventListener("resize", complete);
    return () => {
      live = false;
      finishTravel.current = null;
      window.removeEventListener("resize", complete);
      arrival.cancel();
      departure.cancel();
      delete front.dataset.travelEdge;
    };
  }, [world.mode]);

  useEffect(() => {
    const id = pendingRoomFocus.current;
    if (!id || world.mode.kind !== "idle" || world.room !== id) return;
    const panel = root.current?.querySelector<HTMLElement>(`[data-panel="${id}"]`);
    const frame = requestAnimationFrame(() => {
      if (pendingRoomFocus.current !== id || !panel || panel.inert) return;
      pendingRoomFocus.current = null;
      focusRoom(id);
    });
    return () => cancelAnimationFrame(frame);
  }, [world.mode, world.room, focusRoom]);

  useEffect(() => {
    const fine = window.matchMedia("(any-hover: hover) and (any-pointer: fine)");
    const gates = root.current?.querySelector<HTMLElement>("#room-navigation");
    const hasSelectedText = () => {
      const selection = document.getSelection();
      return !!selection && !selection.isCollapsed && selection.toString() !== "";
    };
    const scheduleHold = () => {
      const pending = hold.current;
      if (!pending) return;
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(prepareTimer.current);
      const delay = inhibitedUntil.current - performance.now();
      if (delay > 0) {
        delete pending.edge.dataset.winding;
        if (preview.current) delete preview.current.dataset.winding;
        holdTimer.current = window.setTimeout(scheduleHold, Math.ceil(delay));
        return;
      }
      if (!pending.edge.matches(":hover") || document.hidden || hasSelectedText()) { cancelHold(); return; }
      pending.edge.dataset.winding = "";
      if (preview.current) preview.current.dataset.winding = "";
      const destination = neighbor(worldRef.current.room, pending.direction);
      // A quick pass only shows the preview. During a deliberate hold, prepare
      // one inert project shell before the slide. Embeds still wait for entry.
      if (destination && destination !== "entrance" && !worldRef.current.visited.includes(destination)) {
        prepareTimer.current = window.setTimeout(() => {
          if (hold.current === pending && !document.hidden && pending.edge.matches(":hover")) {
            startTransition(() => setPreparedRoom(destination));
          }
        }, PREPARE_AFTER_MS);
      }
      holdTimer.current = window.setTimeout(() => {
        if (hold.current !== pending) return;
        const state = worldRef.current;
        const target = neighbor(state.room, pending.direction);
        if (target && state.mode.kind === "idle" && !document.hidden && pending.edge.matches(":hover") && !hasSelectedText()) navigate(target);
        else cancelHold();
      }, HOLD_MS);
    };
    const enterFrame = (event: PointerEvent) => {
      const frame = event.target;
      if (event.pointerType !== "mouse" || !fine.matches || !(frame instanceof HTMLIFrameElement) ||
          !frame.hasAttribute("data-no-dwell") || frame.closest("[inert]")) return;
      hoveredEdge.current = blockedEdge.current = null;
      cancelHold();
    };
    const move = (event: PointerEvent) => {
      // The validated frame relay can end a dwell when browser boundary events
      // stay inside the iframe. Only physical movement over a gate can start one.
      if (!event.isTrusted) { enterFrame(event); return; }
      if (event.pointerType !== "mouse" || !fine.matches) return;
      const gate = event.target instanceof Element && gates?.contains(event.target)
        ? event.target.closest<HTMLElement>("[data-edge]") : null;
      const edge = (gate?.dataset.edge as Direction | undefined) ?? null;
      hoveredEdge.current = edge;
      if (edge !== blockedEdge.current) blockedEdge.current = null;
      const state = worldRef.current;
      if (!edge || edge === blockedEdge.current || event.buttons || state.mode.kind !== "idle" || hasSelectedText() || (event.target as Element)?.closest("[data-no-dwell]")) { cancelHold(); return; }
      const target = neighbor(state.room, edge);
      if (!target) { cancelHold(); return; }
      if (hold.current?.direction === edge) return;
      cancelHold();
      if (!gate) return;
      hold.current = { direction: edge, edge: gate };
      gate.dataset.charging = "true";
      preview.current = root.current?.querySelector<HTMLElement>(`[data-preview-room="${target}"]`) ?? null;
      if (preview.current) {
        preview.current.dataset.destinationPreview = target;
        preview.current.hidden = false;
      }
      scheduleHold();
    };
    // An intentional entry can finish once wheel momentum has settled.
    const scroll = () => {
      inhibitedUntil.current = performance.now() + 250;
      if (hold.current) scheduleHold();
    };
    const wheel = (event: WheelEvent) => {
      scroll();
      cancelHold();
      const state = worldRef.current;
      if (state.mode.kind !== "idle" || event.ctrlKey || event.metaKey || event.shiftKey ||
          !(event.target instanceof Element) || !event.target.closest("[data-edge]")) return;
      const mode = event.deltaMode;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const scroller = node?.querySelector<HTMLElement>(`[data-room-scroll="${state.room}"]`);
      if (!scroller) return;
      if (scroller.dataset.scrollSmoothing === "wheel") {
        // Give the active room the same wheel gesture it receives off the gate.
        const forwarded = new WheelEvent("wheel", { deltaY: event.deltaY, deltaX: event.deltaX, deltaMode: mode, cancelable: true });
        if (!scroller.dispatchEvent(forwarded)) return;
      }
      const unit = mode === WheelEvent.DOM_DELTA_PAGE ? scroller.clientHeight : mode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      scroller.scrollBy({ top: event.deltaY * unit, behavior: "instant" });
    };
    const blur = () => { hoveredEdge.current = blockedEdge.current = null; cancelHold(); };
    const leave = (event: PointerEvent) => {
      if (!event.relatedTarget) { blur(); return; }
      const gate = hold.current?.edge;
      if (gate && event.target instanceof Node && gate.contains(event.target) &&
          event.relatedTarget instanceof Node && !gate.contains(event.relatedTarget)) cancelHold();
    };
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", cancelHold, { passive: true });
    window.addEventListener("pointercancel", cancelHold, { passive: true });
    window.addEventListener("keydown", cancelHold);
    window.addEventListener("pointerout", leave, { passive: true });
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", blur);
    document.addEventListener("selectionchange", cancelHold);
    const node = root.current;
    node?.addEventListener("pointerover", enterFrame, { passive: true });
    node?.addEventListener("scroll", scroll, { capture: true, passive: true });
    node?.addEventListener("wheel", wheel, { passive: true });
    return () => {
      cancelHold();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", cancelHold);
      window.removeEventListener("pointercancel", cancelHold);
      window.removeEventListener("keydown", cancelHold);
      window.removeEventListener("pointerout", leave);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", blur);
      document.removeEventListener("selectionchange", cancelHold);
      node?.removeEventListener("pointerover", enterFrame);
      node?.removeEventListener("scroll", scroll, true);
      node?.removeEventListener("wheel", wheel);
    };
  }, [cancelHold, navigate]);

  const closeMap = useCallback(() => {
    setWorld(current => ({ ...current, mode: { kind: "idle" } }));
  }, []);
  const openMap = useCallback(() => {
    if (worldRef.current.mode.kind === "travel") return;
    cancelHold();
    setWorld(current => ({ ...current, mode: { kind: "map" } }));
  }, [cancelHold]);

  useEffect(() => {
    const modal = dialog.current;
    if (world.mode.kind !== "map" || !modal) return;
    modal.showModal();
    return () => { modal.close(); };
  }, [world.mode]);

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "m" || !event.shiftKey || event.repeat || event.metaKey || event.ctrlKey || event.altKey || (event.target as Element)?.closest("input, textarea, select, [contenteditable=true]")) return;
      event.preventDefault();
      if (worldRef.current.mode.kind === "map") closeMap(); else openMap();
    };
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [closeMap, openMap]);

  useEffect(() => { document.title = `${rooms[world.room].label} — Sameer Jain`; }, [world.room]);

  const traveling = world.mode.kind === "travel";
  const current = rooms[world.room];
  const panels = preparedRoom && !world.visited.includes(preparedRoom) ? [...world.visited, preparedRoom] : world.visited;
  return <AmbientMotionProvider value={!idlePaused}><div ref={root} className={styles.world} data-world-room={world.room} data-world-mode={world.mode.kind} data-reduced-motion={reduced} data-idle-paused={idlePaused}
    style={{ "--room-color": current.color, "--charge-duration": `${HOLD_MS}ms` } as CSSProperties}>
    <a href="#room-navigation" className={styles.skip}>Skip to room navigation</a>
    <header className={styles.header} data-no-dwell>
      <Link href="/" prefetch={false} onClick={event => followLink(event, "entrance")} className={styles.signature} aria-label="Sameer Jain, entrance">sj<span>↗</span></Link>
      <span className={styles.location}><span className={styles.locationDot} />{current.label}</span>
      <button ref={mapButton} onClick={openMap} disabled={traveling} className={styles.mapButton} aria-haspopup="dialog" aria-label="Open portfolio map">
        <span className={styles.miniMap} aria-hidden="true">{roomIds.map(id => <i key={id} data-current={id === world.room} style={{ gridColumn: rooms[id].x + 2, gridRow: rooms[id].y + 2 }} />)}</span>
        Map <kbd>⇧ M</kbd>
      </button>
    </header>
    <div className={styles.rooms}>
      {panels.map(id => <RoomPanel key={id} id={id} hasEntered={world.visited.includes(id)} active={world.mode.kind === "idle" && world.room === id} entering={world.mode.kind === "travel" && world.mode.to === id} visible={world.room === id || (world.mode.kind === "travel" && world.mode.to === id)} />)}
    </div>
    {directions.map(direction => {
      const target = neighbor(world.room, direction);
      return target && <DestinationPreview key={target} room={target} direction={direction} />;
    })}
    <nav id="room-navigation" aria-label="Adjacent rooms" className={styles.edges} aria-hidden={traveling} ref={node => { if (node) node.inert = traveling; }}>
      {directions.map(direction => {
        const target = neighbor(world.room, direction);
        return target && <a key={direction} href={roomHref(target)} onClick={event => followLink(event, target)}
          className={`${styles.edge} ${styles[direction]}`} data-edge={direction} data-destination={target} data-charging="false"
          style={{ "--gate-ground": rooms[target].color } as CSSProperties}
          aria-label={`${rooms[target].edgeLabel}, ${direction}. Hold pointer at the edge or activate to enter.`}>
          <svg className={styles.gateSurface} viewBox={direction === "left" || direction === "right" ? "0 0 100 300" : "0 0 300 100"} preserveAspectRatio="none" aria-hidden="true">
            <path d={`${gatePaths[direction]} ${gateEdgePaths[direction]} Z`} fill="transparent" pointerEvents="fill" />
            <path className={styles.gateBody} d={`${gatePaths[direction]} Z`} />
            <path className={styles.gateCharge} d={gatePaths[direction]} pathLength="1" />
          </svg>
          <span className={styles.edgeContent}><span className={styles.edgeArrow} aria-hidden="true">{arrows[direction]}</span><span className={styles.edgeName}>{rooms[target].edgeLabel}</span></span>
        </a>;
      })}
    </nav>
    <p className={styles.srOnly} role="status" aria-live="polite">{!traveling && (world.room === "entrance" ? "Entrance. Scroll for experience and contact, or choose a project room." : `${current.label}. Scroll to explore this room.`)}</p>
    <dialog ref={dialog} className={styles.map} aria-labelledby="map-title" onCancel={event => { event.preventDefault(); closeMap(); }} onClick={event => { if (event.target === event.currentTarget) closeMap(); }} onKeyDown={event => {
      if (event.key !== "Tab") return;
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]"));
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }}>
      <div className={styles.mapInner}>
        <div className={styles.mapTop}><span>Your bearings</span><button onClick={closeMap} aria-label="Close portfolio map" autoFocus>Close ×</button></div>
        <h2 id="map-title">A small world.<br />A few big questions.</h2>
        <p>Choose a room. Come back whenever you like.</p>
        <div className={styles.mapGrid}>
          {roomIds.map(id => <a key={id} href={roomHref(id)} onClick={event => followLink(event, id)} className={styles.mapNode} aria-current={id === world.room ? "location" : undefined}
            style={{ gridColumn: rooms[id].x + 2, gridRow: rooms[id].y + 2, "--node-color": rooms[id].color } as CSSProperties}>
            <span>{id === world.room ? "You are here" : rooms[id].short}</span><strong>{rooms[id].label}</strong><span aria-hidden="true">{id === "entrance" ? "⊙" : "↗"}</span>
          </a>)}
        </div>
        <p className={styles.mapFoot}>Move to an edge and hold to travel, or use the room links.<br /><kbd>Esc</kbd> closes this map.</p>
        <Link className={styles.mapContact} href="/#contact" prefetch={false} onClick={event => followLink(event, "entrance", "#contact")}>Contact</Link>
        <button className={styles.motionToggle} onClick={toggleIdle} disabled={reduced} aria-pressed={idlePaused}>
          {reduced ? "Idle motion off · reduced-motion preference" : idlePaused ? "Full background motion" : "Calmer background motion"}
        </button>
      </div>
    </dialog>
    <RoomCreature room={world.room} active={world.mode.kind === "idle"} paused={idlePaused} />
    <LivingCursor room={world.room} active={world.mode.kind === "idle"} paused={idlePaused} />
    <noscript><style>{`.${styles.mapButton}{display:none!important}`}</style><nav className={styles.noScript} aria-label="All rooms">{roomIds.map(id => <a key={id} href={roomHref(id)}>{rooms[id].label}</a>)}<Link href="/#contact" prefetch={false}>Contact</Link></nav></noscript>
  </div></AmbientMotionProvider>;
}
