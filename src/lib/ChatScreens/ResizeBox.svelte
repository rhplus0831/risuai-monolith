<script>
    import { CharEmotion, ViewBoxsize } from "../../ts/stores.svelte";
    import TransitionImage from "./TransitionImage.svelte";
    import { getEmotion } from "../../ts/util";

    let box = $state();
    let pointerId = null;
    let initialWidth;
    let initialHeight;
    let initialX;
    let initialY;

    function handleStart(event) {
        if (pointerId !== null || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointerId = event.pointerId;
        initialWidth = box.clientWidth;
        initialHeight = box.clientHeight;
        initialX = event.clientX;
        initialY = event.clientY;
    }

    function handleEnd(event) {
        if (pointerId === event.pointerId) pointerId = null;
    }

    function handleMove(event) {
        if (pointerId !== event.pointerId) return;
        event.preventDefault();

        const deltaX = initialX - event.clientX;
        const deltaY = initialY - event.clientY;

        const newWidth = Math.min(initialWidth + deltaX, window.innerWidth * 0.8);
        const newHeight = Math.min(initialHeight + deltaY, window.innerHeight * 0.8);

        ViewBoxsize.set({
            width: newWidth,
            height: newHeight,
        });
    }
</script>

<div class="box bg-darkbg/70" bind:this={box} style="width: {$ViewBoxsize.width}px; height: {$ViewBoxsize.height}px;">
    <TransitionImage classType="risu" src={getEmotion($CharEmotion, "plain")} />
    <div
        role="button"
        tabindex="0"
        class="resize-handle"
        onpointerdown={handleStart}
        onpointermove={handleMove}
        onpointerup={handleEnd}
        onpointercancel={handleEnd}
        onlostpointercapture={handleEnd}
    ></div>
</div>

<style>
    .box {
        position: absolute;
        right: 0px;
        top: 0px;
        border-bottom: 1px solid var(--risu-theme-borderc);
        border-left: 1px solid var(--risu-theme-borderc);
        width: 12rem;
        height: 12rem;
        z-index: 5;
    }

    .resize-handle {
        position: absolute;
        width: 16px;
        height: 16px;
        border-top: 1px solid var(--risu-theme-borderc);
        border-right: 1px solid var(--risu-theme-borderc);
        cursor: sw-resize;
        touch-action: none;
        bottom: 0;
        left: 0;
        z-index: 10;
    }
</style>
