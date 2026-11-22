import { useLanguage } from '~/components/LanguageContextProvider';

interface EventTimes {
    startAt: string;
    endAt: string;
}

interface EventTimeFieldsProps {
    value: EventTimes;
    onChange: (next: EventTimes) => void;
}

export const EventTimeFields = ({value, onChange}: EventTimeFieldsProps) => {
    const {isEnglish} = useLanguage();
    return (
        <>
            <label>
                <span>{isEnglish ? 'Start Time (Pacific)' : '开始时间（太平洋时间）'}</span>
                <input
                    type="datetime-local"
                    value={value.startAt}
                    onChange={e => onChange({startAt: e.target.value, endAt: value.endAt})}
                    className="admin-input"
                />
            </label>
            <label>
                <span>{isEnglish ? 'End Time (Pacific)' : '结束时间（太平洋时间）'}</span>
                <input
                    type="datetime-local"
                    value={value.endAt}
                    onChange={e => onChange({startAt: value.startAt, endAt: e.target.value})}
                    className="admin-input"
                />
            </label>
        </>
    );
};
