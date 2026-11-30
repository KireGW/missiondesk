// Reviewed public section feeds. Keep the publisher's source/article identity and 20-item parser limit.
export const mexicoSectionFeeds:Readonly<Record<string,readonly string[]>>={
  "el-financiero":[
    "https://www.elfinanciero.com.mx/arc/outboundfeeds/rss/category/nacional/?outputType=xml",
    "https://www.elfinanciero.com.mx/arc/outboundfeeds/rss/category/economia/?outputType=xml"],
  "el-universal-national":["https://www.eluniversal.com.mx/arc/outboundfeeds/rss/category/nacion/?outputType=xml"],
  "no-mx-reforma":["https://www.reforma.com/rss/nacional.xml","https://www.reforma.com/rss/negocios.xml"],
  "la-jornada-politica":["https://www.jornada.com.mx/rss/economia.xml"],
};
export const workspaceSourceRequestBudget=33;
