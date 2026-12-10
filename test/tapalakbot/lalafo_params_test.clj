(ns tapalakbot.lalafo-params-test
  (:require [clojure.test :refer [deftest is]]
            [tapalakbot.lalafo-params :as params]))

(deftest lookup-is-separate-and-bounded
  (let [ids (mapv str (range 1 203))
        calls (atom [])
        result (with-redefs [params/fetch-detail
                             (fn [_ id]
                               (swap! calls conj id)
                               (case id
                                 "2" nil
                                 "3" {:params []}
                                 "4" {:params nil}
                                 {:params [{"name" "Доставка"
                                            "value" "Платная доставка, Самовывоз"}]}))]
                 (params/fetch-params (conj ids "1") ["Доставка"]))]
    (is (= (set (map str (range 1 201))) (set @calls)))
    (is (= ["2"] (:failed-ids result)))
    (is (= ["201" "202"] (:skipped-ids result)))
    (is (= [] (get-in result [:params-by-id "3"])))
    (is (contains? (:params-by-id result) "4"))
    (is (nil? (get-in result [:params-by-id "4"])))
    (is (= "Платная доставка, Самовывоз"
           (get-in result [:params-by-id "1" 0 "value"])))))

(deftest empty-input-does-no-work
  (with-redefs [params/fetch-detail (fn [& _] (throw (Exception. "unexpected read")))]
    (is (= {:params-by-id {} :failed-ids [] :skipped-ids []}
           (params/fetch-params ["1"] [])))
    (is (= {:params-by-id {} :failed-ids [] :skipped-ids []}
           (params/fetch-params [] ["Год"])))))

(deftest unexpected-root-and-identity-are-not-success
  (is (nil? (#'params/parse-detail "[]" 1)))
  (is (nil? (#'params/parse-detail "{\"id\":2,\"params\":[]}" 1)))
  (is (nil? (#'params/parse-detail "{\"id\":1,\"params\":{}}" 1)))
  (is (= {:params []} (#'params/parse-detail "{\"id\":1,\"params\":[]}" 1)))
  (is (= {:params nil} (#'params/parse-detail "{\"id\":1,\"params\":null}" 1))))

(deftest deadline-bounds-the-entire-batch
  (let [started (System/nanoTime)
        result (with-redefs [params/batch-timeout-ms 100
                             params/fetch-detail (fn [_ _] (Thread/sleep 5000))]
                 (params/fetch-params (mapv str (range 1 13)) ["Год"]))
        elapsed-ms (/ (- (System/nanoTime) started) 1000000.0)]
    (is (< elapsed-ms 2000))
    (is (= (mapv str (range 1 5)) (:failed-ids result)))
    (is (= (mapv str (range 5 13)) (:skipped-ids result)))
    (is (empty? (:params-by-id result)))))
