import { useMemo } from 'react';
import { useLanguage } from '~/components/LanguageContextProvider';
import { PageNav } from '~/components/PageNav';
import { GoToTop } from '~/components/GoToTop';
import { renderPolicyMarkdown, usePolicy } from '~/lib/policy';
import { localized } from '~/lib/localized';
import { formatSiteTime } from '~/lib/siteTime';

export const PolicyPage = () => {
    const {isEnglish} = useLanguage();
    const {policy, loading} = usePolicy();

    const content = localized(isEnglish, policy.contentEn, policy.contentCn);
    const contentHtml = useMemo(() => renderPolicyMarkdown(content), [content]);

    return (
        <>
            <PageNav title={isEnglish ? 'Policy' : '政策'} account={false}/>
            <div className="policy-page">
                <div className="policy-container">
                    <h1 className="policy-title">
                        {isEnglish ? 'Policy' : '政策'}
                    </h1>
                    {loading ? (
                        <div className="policy-spinner-wrap">
                            <div className="spinner"/>
                        </div>
                    ) : content ? (
                        <div className="policy-text" dangerouslySetInnerHTML={{__html: contentHtml}}/>
                    ) : (
                        <p className="policy-empty">
                            {isEnglish ? 'No policy content available.' : '暂无政策内容。'}
                        </p>
                    )}
                    {!loading && policy.updatedAt && (
                        <p className="policy-updated">
                            {isEnglish ? 'Last updated: ' : '最后更新：'}
                            {formatSiteTime(policy.updatedAt, isEnglish, {
                                year: 'numeric',
                                month: 'numeric',
                                day: 'numeric',
                            })}
                        </p>
                    )}
                    <a href="/" className="policy-back-link">
                        {isEnglish ? '← Back to Home' : '← 返回首页'}
                    </a>
                </div>
            </div>
            <GoToTop/>
        </>
    );
};
