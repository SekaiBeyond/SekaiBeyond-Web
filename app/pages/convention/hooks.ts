import { useEffect, useState } from 'react';
import { CON_NAV_LINKS, useConListing } from '~/lib/conContent';
import { type Duration, splitDuration } from '~/lib/countdown';
import { useInitialNow } from '~/lib/prerendered';
import { parseSiteTime } from '~/lib/siteTime';

export const useMediaQuery = (query: string) => {
    const [matches, setMatches] = useState(false);

    useEffect(() => {
        const list = window.matchMedia(query);
        setMatches(list.matches);

        const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
        list.addEventListener('change', onChange);
        return () => list.removeEventListener('change', onChange);
    }, [query]);

    return matches;
};

interface CountdownState extends Duration {
    started: boolean;
    ended: boolean;
}

const remainingFrom = (target: number, end: number, now: number): CountdownState => {
    const ended = Number.isFinite(end) && now > end;
    const diff = target - now;
    return {...splitDuration(diff), started: Number.isFinite(diff) && diff <= 0, ended};
};

export const useCountdown = (isoDate: string, endIsoDate: string): CountdownState => {
    const target = parseSiteTime(isoDate).getTime();
    const end = parseSiteTime(endIsoDate).getTime();
    const initialNow = useInitialNow().getTime();
    const [countdown, setCountdown] = useState(() => remainingFrom(target, end, initialNow));

    useEffect(() => {
        const tick = () => {
            const next = remainingFrom(target, end, Date.now());
            setCountdown(next);
            return next;
        };

        if (tick().ended || Number.isNaN(target)) return;

        const id = window.setInterval(() => {
            if (tick().ended) window.clearInterval(id);
        }, 1000);
        return () => window.clearInterval(id);
    }, [target, end]);

    return countdown;
};

const MAX_TIMEOUT = 2 ** 31 - 1;

export const useNowAcross = (isoDates: string[]) => {
    const [now, setNow] = useState(useInitialNow().getTime());
    const key = isoDates.join('|');

    useEffect(() => setNow(Date.now()), []);

    useEffect(() => {
        const next = Math.min(
            ...key.split('|')
                .map(iso => parseSiteTime(iso).getTime())
                .filter(time => Number.isFinite(time) && time > now),
        );
        if (!Number.isFinite(next)) return;

        const id = window.setTimeout(() => setNow(Date.now()), Math.min(next - now, MAX_TIMEOUT));
        return () => window.clearTimeout(id);
    }, [key, now]);

    return now;
};

export const useConEnded = () => {
    const {endTime} = useConListing().listing;
    const now = useNowAcross([endTime]);
    const end = parseSiteTime(endTime).getTime();
    return Number.isFinite(end) && now >= end;
};

export const useConNavLinks = () => {
    const ended = useConEnded();
    return ended ? CON_NAV_LINKS.filter(link => link.id !== 'tickets') : CON_NAV_LINKS;
};

export const useScrolledPast = (offset: number) => {
    const [passed, setPassed] = useState(false);

    useEffect(() => {
        const onScroll = () => setPassed(window.scrollY > offset);
        onScroll();
        window.addEventListener('scroll', onScroll, {passive: true});
        return () => window.removeEventListener('scroll', onScroll);
    }, [offset]);

    return passed;
};

export const useActiveSection = (ids: string[]) => {
    const [active, setActive] = useState('');

    useEffect(() => {
        const sections = ids
            .map(id => document.getElementById(id))
            .filter((el): el is HTMLElement => el !== null);
        if (sections.length === 0) return;

        const observer = new IntersectionObserver(
            entries => {
                const visible = entries
                    .filter(entry => entry.isIntersecting)
                    .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
                if (visible) setActive(visible.target.id);
            },
            {rootMargin: '-30% 0px -55% 0px', threshold: [0, 0.25, 0.5, 1]},
        );

        sections.forEach(section => observer.observe(section));
        return () => observer.disconnect();
    }, [ids]);

    return active;
};
